<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
use App\Models\ScanFolder;
use App\Support\DeletedRowEquipment;
use App\Support\OfflineContext;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

/**
 * Scan documents (مستندات المسح): a phone scans QR / Data Matrix codes and each code
 * becomes a row of the document's table. The table can then be edited and saved as Word.
 * Every document is in a folder (ScanFolderController lists them).
 */
class ScanDocumentController extends Controller
{
    /** Seconds sent again by changes(): a row is saved a little after the time written on it. */
    private const CHANGES_OVERLAP = 60;

    /**
     * Every document of every folder, the last changed first: the documents page searches their names.
     *
     * @return Collection<int, ScanDocument>
     */
    public function index(): Collection
    {
        return ScanDocument::query()->with('folder:id,name')->withCount('rows')
            ->latest('updated_at')->latest('id')
            ->get(['id', 'scan_folder_id', 'title', 'updated_at']);
    }

    public function store(Request $request): ScanDocument
    {
        $data = $request->validate([
            'scan_folder_id' => ['required', 'integer', 'exists:scan_folders,id'],
            'title' => ['required', 'string', 'max:191'],
            'columns' => ['nullable', 'array'],
            'duplicate_scope' => ['sometimes', Rule::in(ScanDocument::DUPLICATE_SCOPES)],
        ]);

        return ScanDocument::create([
            'scan_folder_id' => $data['scan_folder_id'],
            'title' => $data['title'],
            'columns' => isset($data['columns']) ? $this->validColumns($data['columns']) : ScanDocument::defaultColumns(),
            'duplicate_scope' => $data['duplicate_scope'] ?? 'document',
            'created_by' => $request->user()->id,
            'updated_by' => $request->user()->id,
        ])->load('createdBy:id,name')->loadCount('rows');
    }

    /** @return array{revision: int} */
    public function revision(ScanDocument $scanDocument): array
    {
        return ['revision' => $scanDocument->revision];
    }

    public function show(ScanDocument $scanDocument): array
    {
        return $this->full($scanDocument);
    }

    /**
     * What changed since an earlier answer (its `stamp`), for a screen that has the rest: the rows
     * added or edited, and every row's id, equipment and when that was deleted, so the screen can drop the deleted ones
     * and knows when it misses one (it then loads the whole document).
     *
     * @return array{document: ScanDocument, rows: Collection, all: list<array{0: int, 1: int|null, 2: string|null}>, stamp: int}
     */
    public function changes(Request $request, ScanDocument $scanDocument): array
    {
        $data = $request->validate(['since' => ['required', 'integer', 'min:0']]);
        $stamp = now()->timestamp;
        $since = Carbon::createFromTimestamp($data['since'] - self::CHANGES_OVERLAP, config('app.timezone'));
        $all = $scanDocument->rows()->get(['id', 'scan_document_id', 'parent_id', 'equipment_id', 'code']);
        DeletedRowEquipment::note($all);

        return [
            'document' => $scanDocument->load(['createdBy:id,name', 'folder:id,name']),
            'rows' => $scanDocument->rows()->with('scannedBy:id,name')->where('updated_at', '>=', $since)->get(),
            'all' => $all->map(fn (ScanDocumentRow $row) => [$row->id, $row->equipment_id, $row->equipment_deleted_at])->all(),
            'stamp' => $stamp,
        ];
    }

    /** Title, columns (add, rename, reorder, remove) and where duplicates are checked. */
    public function update(Request $request, ScanDocument $scanDocument): array
    {
        $data = $request->validate([
            'title' => ['sometimes', 'required', 'string', 'max:191'],
            'columns' => ['sometimes', 'array'],
            'duplicate_scope' => ['sometimes', Rule::in(ScanDocument::DUPLICATE_SCOPES)],
        ]);
        if (array_key_exists('columns', $data)) {
            $data['columns'] = $this->validColumns($data['columns']);
        }
        $scanDocument->fill($data + ['updated_by' => $request->user()->id]);
        $scanDocument->revision++;
        $scanDocument->save();

        return $this->full($scanDocument);
    }

    public function destroy(ScanDocument $scanDocument): Response
    {
        ScanDocumentRow::deletePhotoFiles($scanDocument->rows());
        $scanDocument->delete();

        return response()->noContent();
    }

    /**
     * Adds one scanned code as a new row. A code already there is not added again: "there" is the
     * document, or every document of its folder (duplicate_scope). The answer then says which
     * document and row have it.
     *
     * A code read as text by the camera comes with a photo of the line read, kept with a new row.
     * With parent_id the new row is an accessory of that main row, shown under it.
     *
     * @return array{status: string, row: ScanDocumentRow, row_number: int|string, document: array{id: int, title: string}}
     */
    public function scan(Request $request, ScanDocument $scanDocument): array
    {
        $data = $request->validate([
            'code' => ['required', 'string', 'max:500'],
            'photo' => ['sometimes', 'file', 'max:4096', 'mimes:jpg,jpeg,png,webp'],
            'parent_id' => ['sometimes', 'nullable', 'integer'],
        ]);
        $parentId = $this->parentId($scanDocument, $data['parent_id'] ?? null);
        $code = trim($data['code']);
        if ($code === '') {
            throw ValidationException::withMessages(['code' => 'scan_empty']);
        }

        try {
            [$status, $row] = DB::transaction(function () use ($request, $scanDocument, $code, $parentId) {
                // One scan at a time per folder, so two phones cannot add the same code to two of its documents
                ScanFolder::query()->whereKey($scanDocument->scan_folder_id)->lockForUpdate()->first();
                ScanDocument::query()->whereKey($scanDocument->id)->lockForUpdate()->first();

                $existing = $scanDocument->duplicateCandidates()->where('code', $code)->first();
                if ($existing) {
                    return ['duplicate', $existing];
                }

                return ['added', $scanDocument->rows()->create([
                    'parent_id' => $parentId,
                    'position' => $this->nextPosition($scanDocument),
                    'code' => $code,
                    'cells' => [],
                    // Scanned on a phone without a connection: when it really was (App\Support\OfflineContext)
                    'scanned_at' => OfflineContext::at() ?? now(),
                    'scanned_by' => $request->user()->id,
                ])];
            });
        } catch (UniqueConstraintViolationException) {
            // Two phones scanned the same code into this document at the same moment
            [$status, $row] = ['duplicate', $scanDocument->rows()->where('code', $code)->firstOrFail()];
        }
        if ($status === 'added') {
            if ($request->hasFile('photo')) {
                $row->update(['photo_path' => $request->file('photo')->storeAs(ScanDocumentRow::PHOTO_FOLDER, Str::uuid().'.jpg')]);
            }
            $scanDocument->increment('revision');
        }
        $rowDocument = $row->scan_document_id === $scanDocument->id ? $scanDocument : $row->document;

        return [
            'status' => $status,
            'row' => $row,
            'row_number' => $row->number(),
            'document' => ['id' => $rowDocument->id, 'title' => $rowDocument->title],
        ];
    }

    /** An empty row typed by hand, at the end of the table, or under its main row (parent_id). */
    public function storeRow(Request $request, ScanDocument $scanDocument): ScanDocumentRow
    {
        $data = $request->validate(['parent_id' => ['sometimes', 'nullable', 'integer']]);
        $parentId = $this->parentId($scanDocument, $data['parent_id'] ?? null);

        return DB::transaction(function () use ($scanDocument, $parentId) {
            // Rows added at the same moment take their places one after the other
            ScanDocument::query()->whereKey($scanDocument->id)->lockForUpdate()->first();
            $row = $scanDocument->rows()->create(['parent_id' => $parentId, 'position' => $this->nextPosition($scanDocument), 'cells' => []]);
            $scanDocument->increment('revision');

            return $row;
        });
    }

    /** Edits the scanned text and/or the typed cells of one row. */
    public function updateRow(Request $request, ScanDocument $scanDocument, ScanDocumentRow $row): ScanDocumentRow
    {
        abort_unless($row->scan_document_id === $scanDocument->id, 404);
        $data = $request->validate([
            'code' => ['sometimes', 'nullable', 'string', 'max:500'],
            'cells' => ['sometimes', 'array'],
            'cells.*' => ['nullable', 'string', 'max:2000'],
        ]);

        if (array_key_exists('code', $data)) {
            $code = trim((string) $data['code']);
            $code = $code === '' ? null : $code;
            if ($code !== null && $scanDocument->duplicateCandidates()->where('code', $code)->whereKeyNot($row->id)->exists()) {
                throw ValidationException::withMessages(['code' => $scanDocument->duplicate_scope === 'folder' ? 'scan_duplicate_folder' : 'scan_duplicate']);
            }
            $row->code = $code;
        }
        if (array_key_exists('cells', $data)) {
            $allowed = array_flip($scanDocument->cellKeys());
            $row->cells = array_merge($row->cells ?? [], array_intersect_key($data['cells'], $allowed));
        }
        $row->save();
        $scanDocument->increment('revision');

        return $row;
    }

    public function destroyRow(ScanDocument $scanDocument, ScanDocumentRow $row): Response
    {
        abort_unless($row->scan_document_id === $scanDocument->id, 404);
        // Its accessory rows go with it (the database deletes them, not their photos)
        ScanDocumentRow::deletePhotoFiles(ScanDocumentRow::query()->where(fn ($q) => $q->whereKey($row->id)->orWhere('parent_id', $row->id)));
        $row->delete();
        $scanDocument->increment('revision');

        return response()->noContent();
    }

    /** The photo of the line a row's code was read from (text mode). Anyone can see it, as the document. */
    public function rowPhoto(ScanDocument $scanDocument, ScanDocumentRow $row): BinaryFileResponse
    {
        abort_unless($row->scan_document_id === $scanDocument->id && $row->photo_path && Storage::exists($row->photo_path), 404);

        // The URL changes with the photo (ScanDocumentRow::photo_url), so it can be cached
        return response()->file(Storage::path($row->photo_path), ['Cache-Control' => 'public, max-age=31536000']);
    }

    /** @return array{document: ScanDocument, rows: Collection, stamp: int} */
    private function full(ScanDocument $scanDocument): array
    {
        $stamp = now()->timestamp;
        $rows = $scanDocument->rows()->with('scannedBy:id,name')->get();
        DeletedRowEquipment::note($rows);

        return [
            // Read before the rows: what changes meanwhile is sent again by changes()
            'stamp' => $stamp,
            'document' => $scanDocument->load(['createdBy:id,name', 'folder:id,name']),
            'rows' => $rows,
        ];
    }

    private function nextPosition(ScanDocument $scanDocument): int
    {
        return (int) $scanDocument->rows()->max('position') + 1;
    }

    /** A main row of this document an accessory row can be added under, or a 422. */
    private function parentId(ScanDocument $scanDocument, mixed $parentId): ?int
    {
        if ($parentId === null) {
            return null;
        }
        $parent = ScanDocumentRow::find($parentId);
        if (! $parent || $parent->scan_document_id !== $scanDocument->id || $parent->parent_id !== null) {
            throw ValidationException::withMessages(['parent_id' => 'scan_parent_invalid']);
        }

        return $parent->id;
    }

    /**
     * Built-in columns keep their key; added ones get keys like `c_ab12`. The scanned text column
     * can be renamed or moved but never removed.
     *
     * @param  array<int, mixed>  $columns
     * @return list<array{key: string, label: string}>
     */
    private function validColumns(array $columns): array
    {
        $clean = [];
        foreach ($columns as $column) {
            $key = is_array($column) ? (string) ($column['key'] ?? '') : '';
            $label = is_array($column) ? trim((string) ($column['label'] ?? '')) : '';
            $isKnown = in_array($key, ScanDocument::BUILT_IN_COLUMNS, true) || preg_match('/^c_[a-z0-9]{1,20}$/', $key);
            if (! $isKnown || $label === '' || mb_strlen($label) > 100 || isset($clean[$key])) {
                throw ValidationException::withMessages(['columns' => 'scan_doc_bad_columns']);
            }
            $clean[$key] = ['key' => $key, 'label' => $label];
        }
        if (! isset($clean['code']) || count($clean) > 30) {
            throw ValidationException::withMessages(['columns' => 'scan_doc_bad_columns']);
        }

        return array_values($clean);
    }
}
