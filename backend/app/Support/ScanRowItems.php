<?php

namespace App\Support;

use App\Models\ScanDocumentRow;
use Illuminate\Support\LazyCollection;

/**
 * Rows of scan documents (مستندات المسح) shown as if they were equipment: the scanned text is
 * the serial number and the document's other columns are its fields. The scan page lists them
 * after equipment and boxes, unless it is set to equipment only (LookupController).
 *
 * The phone's copy (frontend/src/offlineData.js, scanRow*) does the same, so keep the two in step.
 */
class ScanRowItems
{
    /** Columns that are not fields: the row number, the scanned text and when it was scanned. */
    private const BUILT_IN = ['no', 'code', 'scanned_at'];

    /** A column with one of these names gives the item its name (compared without case or spaces). */
    public const NAME_LABELS = ['الاسم', 'اسم', 'اسم المعدة', 'اسم الصنف', 'الصنف', 'المعدة', 'name', 'item'];

    /**
     * Every row, main rows before accessory rows, as equipment is listed. Cells are JSON (Arabic
     * saved as \uXXXX), so rows are compared in find() rather than in SQL; kept once read.
     *
     * @return LazyCollection<int, ScanDocumentRow>
     */
    public static function all(): LazyCollection
    {
        return ScanDocumentRow::with(['document:id,title,scan_folder_id,columns', 'document.folder:id,name', 'parent.document:id,columns'])
            ->orderByRaw('parent_id is not null')->orderBy('id')->lazy(500)->remember();
    }

    /**
     * Rows whose scanned text or any column is what is looked for, oldest first.
     *
     * @param  LazyCollection<int, ScanDocumentRow>  $rows
     * @param  callable(string): bool  $test
     * @return list<array<string, mixed>>
     */
    public static function find(LazyCollection $rows, callable $test, int $limit, bool $codeOnly = false): array
    {
        $matches = fn (?string $value) => $value !== null && $value !== '' && $test($value);

        $found = [];
        foreach ($rows as $row) {
            if (! $row->document) {
                continue;
            }
            if ($matches($row->code)) {
                $match = ['by' => 'serial', 'key' => null];
            } elseif ($codeOnly) {
                continue;
            } else {
                $field = collect(self::fields($row))->first(fn (array $f) => $matches($f['value']));
                if (! $field) {
                    continue;
                }
                $match = ['by' => 'field', 'key' => $field['key']];
            }
            $found[] = [
                'type' => 'row',
                'id' => $row->id,
                'serial_number' => $row->code,
                'display_name' => self::name($row),
                'category' => null,
                'parent' => $row->parent ? self::brief($row->parent) : null,
                'photo_url' => $row->photo_url,
                'document' => self::document($row),
                'match' => $match,
            ];
            if (count($found) >= $limit) {
                break;
            }
        }

        return $found;
    }

    /**
     * The page of one row, shaped like an equipment page.
     *
     * @return array<string, mixed>
     */
    public static function page(ScanDocumentRow $row): array
    {
        $row->loadMissing(['document:id,title,scan_folder_id,columns', 'document.folder:id,name', 'scannedBy:id,name', 'parent.document:id,columns', 'children.document:id,columns']);

        return [
            'id' => $row->id,
            'serial_number' => $row->code,
            'display_name' => self::name($row),
            'row_no' => $row->number(),
            'parent' => $row->parent ? self::brief($row->parent) : null,
            'accessories' => $row->children->map(fn (ScanDocumentRow $child) => self::brief($child) + ['fields' => self::fields($child)])->values()->all(),
            'fields' => self::fields($row),
            'photo_url' => $row->photo_url,
            'scanned_at' => $row->scanned_at?->toIso8601String(),
            'scanned_by' => $row->scannedBy?->name,
            'document' => self::document($row),
        ];
    }

    /**
     * The document a row is in, and its folder, so the row can be opened in its table.
     *
     * @return array{id: int, title: string, folder: ?string}|null
     */
    public static function document(ScanDocumentRow $row): ?array
    {
        $document = $row->document;

        return $document ? ['id' => $document->id, 'title' => $document->title, 'folder' => $document->folder?->name] : null;
    }

    /**
     * A row named in another's page or result: its id, scanned text and name.
     *
     * @return array{id: int, serial_number: ?string, display_name: ?string}
     */
    public static function brief(ScanDocumentRow $row): array
    {
        return ['id' => $row->id, 'serial_number' => $row->code, 'display_name' => self::name($row)];
    }

    /**
     * The row's filled columns, in the document's order, as equipment fields.
     *
     * @return list<array{key: string, value: string}>
     */
    public static function fields(ScanDocumentRow $row): array
    {
        $cells = $row->cells ?? [];
        $fields = [];
        foreach ($row->document?->columns ?? [] as $column) {
            $key = $column['key'] ?? null;
            if (! $key || in_array($key, self::BUILT_IN, true)) {
                continue;
            }
            $value = trim((string) ($cells[$key] ?? ''));
            if ($value !== '') {
                $fields[] = ['key' => (string) ($column['label'] ?? $key), 'value' => $value];
            }
        }

        return $fields;
    }

    /** The value of the row's name column, if the document has one. */
    public static function name(ScanDocumentRow $row): ?string
    {
        $names = array_map(fn ($n) => self::plain($n), self::NAME_LABELS);
        foreach (self::fields($row) as $field) {
            if (in_array(self::plain($field['key']), $names, true)) {
                return $field['value'];
            }
        }

        return null;
    }

    private static function plain(string $label): string
    {
        return mb_strtolower(preg_replace('/\s+/u', ' ', trim($label)));
    }
}
