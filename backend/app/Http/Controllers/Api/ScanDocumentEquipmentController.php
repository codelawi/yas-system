<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ActivityLog;
use App\Models\Equipment;
use App\Models\EquipmentGroup;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
use App\Support\DeletedRowEquipment;
use App\Support\EquipmentRows;
use App\Support\FieldDiff;
use App\Support\ScanRowItems;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * «إدراج كمعدات»: puts a scan document's rows in the system as equipment. Each main row with a
 * scanned text becomes main equipment (the text is its serial number, the columns its fields),
 * and its accessory rows become its accessories. Rows with no scanned text are left out.
 *
 * A review comes first (preview), as for a Word import: new rows, rows whose serial number
 * the system already has (overwrite or skip), rows inserted before, and rows whose equipment was
 * deleted since (insert again, or delete the row too). Inserted rows keep the
 * equipment they became (equipment_id), so the document shows them as inserted.
 *
 * The group can also be one named after the document (group_from_title), made if needed.
 */
class ScanDocumentEquipmentController extends Controller
{
    /**
     * What inserting would do, row by row.
     *
     * @return array{document: array{id: int, title: string}, items: list<array<string, mixed>>, no_code: int}
     */
    public function preview(ScanDocument $scanDocument): array
    {
        [$mains, $children] = $this->rows($scanDocument);
        $existing = $this->existingMain($mains);
        $deleted = DeletedRowEquipment::details($mains->concat($children->flatten(1)));

        $items = [];
        $noCode = 0;
        foreach ($mains as $row) {
            $serial = $this->serial($row);
            if ($serial === null) {
                $noCode++;

                continue;
            }
            $equipment = $existing->get(mb_strtolower($serial));
            $items[] = [
                'row_id' => $row->id,
                'no' => $row->number(),
                'serial' => $serial,
                'name' => ScanRowItems::name($row),
                'fields' => ScanRowItems::fields($row),
                // Inserted by this document before, or a serial number the system already has, or marked by hand
                'status' => ! $equipment ? ($deleted->has($row->id) ? 'deleted' : ($row->marked_inserted ? 'marked' : 'new')) : ($row->equipment_id === $equipment->id ? 'inserted' : 'existing'),
                // When it was inserted, then deleted, and by whom
                'deleted' => $deleted->get($row->id),
                'equipment' => $equipment ? [
                    'id' => $equipment->id,
                    'inserted_at' => $equipment->created_at?->toIso8601String(),
                    'display_name' => EquipmentController::displayName($equipment),
                    'fields' => $equipment->fieldList(),
                ] : null,
                'accessories' => $children->get($row->id, collect())->map(fn (ScanDocumentRow $child) => [
                    'row_id' => $child->id,
                    'serial' => $this->serial($child),
                    'name' => ScanRowItems::name($child),
                    'fields' => ScanRowItems::fields($child),
                    'deleted' => $deleted->get($child->id),
                ])->values()->all(),
            ];
        }

        return ['document' => ['id' => $scanDocument->id, 'title' => $scanDocument->title], 'items' => $items, 'no_code' => $noCode];
    }

    /**
     * Inserts the rows chosen in the review. Overwriting keeps the equipment's other fields: the
     * document's columns only replace the fields with the same names. delete_row takes a row whose
     * equipment was deleted out of the document, with its accessory rows.
     *
     * @return array{created: int, updated: int, skipped: int, accessories: int, rows_deleted: int}
     */
    public function commit(Request $request, ScanDocument $scanDocument): array
    {
        $data = $request->validate([
            // A group for every new or overwritten equipment; left out: each joins the group with its name
            'group_id' => ['nullable', 'integer', 'exists:equipment_groups,id'],
            // A group named after the document instead: made now, or the group that already has that name
            'group_from_title' => ['sometimes', 'boolean'],
            'items' => ['required', 'array'],
            'items.*.row_id' => ['required', 'integer'],
            'items.*.action' => ['required', Rule::in(['create', 'overwrite', 'skip', 'delete_row'])],
        ]);
        $userId = $request->user()->id;
        $actions = collect($data['items'])->pluck('action', 'row_id');
        $counts = ['created' => 0, 'updated' => 0, 'skipped' => 0, 'accessories' => 0, 'rows_deleted' => 0];
        $group = null;

        DB::transaction(function () use ($scanDocument, $data, $actions, $userId, &$counts, &$group) {
            // Inserted by two people at once: the second waits, then finds the equipment already there
            ScanDocument::query()->whereKey($scanDocument->id)->lockForUpdate()->first();
            $group = ! empty($data['group_from_title'])
                ? $this->titleGroup($scanDocument, $userId)
                : (isset($data['group_id']) ? EquipmentGroup::find($data['group_id']) : null);

            [$mains, $children] = $this->rows($scanDocument);
            $existing = $this->existingMain($mains);

            // Only rows whose equipment is still deleted: someone may have put it back meanwhile
            $gone = DeletedRowEquipment::of($mains)->keys()->filter(fn (int $id) => $actions->get($id) === 'delete_row');
            if ($gone->isNotEmpty()) {
                $counts['rows_deleted'] = $gone->count();
                EquipmentRows::delete(ScanDocumentRow::query()->whereIn('id', $gone)->orWhereIn('parent_id', $gone)->get());
                $mains = $mains->whereNotIn('id', $gone)->values();
            }

            foreach ($mains as $row) {
                $serial = $this->serial($row);
                $action = $actions->get($row->id, 'skip');
                if ($serial === null || in_array($action, ['skip', 'delete_row'], true)) {
                    $counts['skipped']++;

                    continue;
                }
                $equipment = $existing->get(mb_strtolower($serial));
                if ($equipment && $action !== 'overwrite') {
                    $counts['skipped']++;

                    continue;
                }

                $fields = ScanRowItems::fields($row);
                if ($equipment) {
                    $this->overwrite($equipment, $fields, $group, $userId);
                    $counts['updated']++;
                } else {
                    Equipment::purgeTrashedSerial($serial);
                    $equipment = $this->create($serial, $fields, $group, $userId);
                    $counts['created']++;
                }
                $row->update(['equipment_id' => $equipment->id, 'marked_inserted' => false]);

                foreach ($children->get($row->id, collect()) as $child) {
                    $accessory = $this->accessory($equipment, $child, $userId);
                    if ($accessory) {
                        $counts['accessories']++;
                    }
                }
            }
            $scanDocument->increment('revision');
        });

        return $counts + ['group' => $group?->only(['id', 'name'])];
    }

    /**
     * Marks main rows (and their accessory rows) as inserted without inserting anything, for rows
     * whose equipment was added before the document kept track of it, or takes the mark off. A row
     * is linked to the equipment holding its serial number; with none, it is only marked. A row
     * whose equipment was deleted is left as it is: the review is where to decide about it.
     *
     * @return array{document: ScanDocument, rows: Collection<int, ScanDocumentRow>, stamp: int, marked: int, linked: int, deleted: int}
     */
    public function mark(Request $request, ScanDocument $scanDocument): array
    {
        $data = $request->validate([
            'row_ids' => ['required', 'array', 'max:20000'],
            'row_ids.*' => ['integer'],
            'inserted' => ['required', 'boolean'],
        ]);
        $chosen = array_flip($data['row_ids']);
        $counts = ['marked' => 0, 'linked' => 0, 'deleted' => 0];

        DB::transaction(function () use ($scanDocument, $chosen, $data, &$counts) {
            ScanDocument::query()->whereKey($scanDocument->id)->lockForUpdate()->first();
            [$mains, $children] = $this->rows($scanDocument);
            $mains = $mains->filter(fn (ScanDocumentRow $r) => isset($chosen[$r->id]) && $this->serial($r) !== null);
            $existing = $data['inserted'] ? $this->existingMain($mains) : collect();
            $existing->each->loadMissing('accessories');
            if ($data['inserted']) {
                $gone = DeletedRowEquipment::of($mains);
                $counts['deleted'] = $gone->count();
                $mains = $mains->whereNotIn('id', $gone->keys());
            }

            foreach ($mains as $row) {
                $equipment = $existing->get(mb_strtolower((string) $this->serial($row)));
                $this->markRow($row, $equipment, $data['inserted']);
                $counts['marked']++;
                $counts['linked'] += $equipment ? 1 : 0;
                foreach ($children->get($row->id, collect()) as $child) {
                    $this->markRow($child, $equipment ? $this->sameAccessory($equipment, $child) : null, $data['inserted']);
                }
            }
            $scanDocument->increment('revision');
        });

        return app(ScanDocumentController::class)->show($scanDocument->refresh()) + $counts;
    }

    /** A row already linked to equipment keeps its link, unless another holds its serial number now. */
    private function markRow(ScanDocumentRow $row, ?Equipment $equipment, bool $inserted): void
    {
        $equipmentId = $inserted ? ($equipment?->id ?? $row->equipment()->value('id')) : null;
        $row->update(['equipment_id' => $equipmentId, 'marked_inserted' => $inserted && $equipmentId === null]);
    }

    /** The accessory of this equipment that an accessory row stands for: the same serial number, or the same name with none. */
    private function sameAccessory(Equipment $parent, ScanDocumentRow $row): ?Equipment
    {
        $serial = $this->serial($row);
        $name = ScanRowItems::name($row);

        return $parent->accessories->first(fn (Equipment $a) => $serial !== null
            ? mb_strtolower(rtrim((string) $a->serial_number)) === mb_strtolower($serial)
            : $name !== null && $a->serial_number === null && $a->name === $name);
    }

    /** The group named after the document: the one that already has that name, or a new one. */
    private function titleGroup(ScanDocument $scanDocument, int $userId): EquipmentGroup
    {
        $name = trim($scanDocument->title);
        if (EquipmentGroup::keyFor($name) === '') {
            throw ValidationException::withMessages(['group_from_title' => 'group_name_invalid']);
        }

        return EquipmentGroup::where('name_key', EquipmentGroup::keyFor($name))->first()
            ?? EquipmentGroup::create(['name' => mb_substr($name, 0, 191), 'created_by' => $userId]);
    }

    /**
     * The document's main rows and its accessory rows by main row, in the table's order.
     *
     * @return array{0: Collection<int, ScanDocumentRow>, 1: Collection<int, Collection<int, ScanDocumentRow>>}
     */
    private function rows(ScanDocument $scanDocument): array
    {
        $rows = $scanDocument->rows()->get();
        foreach ($rows as $row) {
            $row->setRelation('document', $scanDocument);
        }

        return [$rows->whereNull('parent_id')->values(), $rows->whereNotNull('parent_id')->groupBy('parent_id')];
    }

    /**
     * Main equipment holding these rows' serial numbers, by serial in lower case.
     *
     * @param  Collection<int, ScanDocumentRow>  $mains
     * @return Collection<string, Equipment>
     */
    private function existingMain(Collection $mains): Collection
    {
        $serials = $mains->map(fn (ScanDocumentRow $r) => $this->serial($r))->filter()->unique()->values()->all();

        return Equipment::with(['fields', 'group:id,name'])
            ->whereNull('parent_id')
            ->whereIn('serial_number', $serials)
            ->get()
            ->keyBy(fn (Equipment $e) => mb_strtolower(rtrim($e->serial_number)));
    }

    private function serial(ScanDocumentRow $row): ?string
    {
        $code = trim((string) $row->code);

        return $code === '' ? null : $code;
    }

    /** @param  list<array{key: string, value: string}>  $fields */
    private function create(string $serial, array $fields, ?EquipmentGroup $group, int $userId): Equipment
    {
        $equipment = Equipment::create([
            'serial_number' => $serial,
            'group_id' => $group?->id,
            'created_by' => $userId,
            'updated_by' => $userId,
        ]);
        $equipment->syncFields($fields);
        ActivityLog::record($equipment, 'created', ['added' => $equipment->fieldList()], $userId);
        if ($group) {
            ActivityLog::record($equipment, 'group_changed', ['summary' => '→ '.$group->name], $userId);
        } else {
            // A new unit joins the group of its kind (same name), if there is one
            EquipmentGroup::joinByName($equipment);
        }

        return $equipment;
    }

    /**
     * The document's columns replace the fields with the same names; the others stay.
     *
     * @param  list<array{key: string, value: string}>  $fields
     */
    private function overwrite(Equipment $equipment, array $fields, ?EquipmentGroup $group, int $userId): void
    {
        $before = $equipment->fieldList();
        $given = collect($fields)->keyBy('key');
        $merged = collect($before)
            ->map(fn (array $f) => $given->has($f['key']) ? $given[$f['key']] : $f)
            ->concat($given->except(array_column($before, 'key'))->values())
            ->values()
            ->all();
        $equipment->update(['updated_by' => $userId]);
        $equipment->syncFields($merged);
        $equipment->load('fields');
        $changes = FieldDiff::make($before, $equipment->fieldList());
        if ($changes) {
            ActivityLog::record($equipment, 'updated', $changes, $userId);
        }
        if ($group && (int) $equipment->group_id !== $group->id) {
            $equipment->update(['group_id' => $group->id]);
            ActivityLog::record($equipment, 'group_changed', ['summary' => '→ '.$group->name], $userId);
        }
    }

    /**
     * An accessory row under its main equipment, unless that equipment already has an accessory
     * with the same serial number (or, with no serial, the same name and no serial).
     */
    private function accessory(Equipment $parent, ScanDocumentRow $row, int $userId): ?Equipment
    {
        $serial = $this->serial($row);
        $name = ScanRowItems::name($row);
        $same = $parent->accessories()
            ->when($serial !== null, fn ($q) => $q->where('serial_number', $serial), fn ($q) => $q->whereNull('serial_number')->where('name', $name))
            ->first();
        if ($same) {
            $row->update(['equipment_id' => $same->id, 'marked_inserted' => false]);

            return null;
        }

        $accessory = Equipment::create([
            'parent_id' => $parent->id,
            'serial_number' => $serial,
            'name' => $name,
            'category' => $parent->category,
            'created_by' => $userId,
            'updated_by' => $userId,
        ]);
        $accessory->syncFields(ScanRowItems::fields($row));
        ActivityLog::record($accessory, 'created', ['added' => $accessory->fieldList()], $userId);
        ActivityLog::record($parent, 'accessory_added', ['accessory' => $accessory->only(['id', 'serial_number', 'name'])], $userId);
        // An accessory goes wherever its main equipment is
        $accessory->boxes()->attach($parent->boxes()->pluck('boxes.id')->all());
        $row->update(['equipment_id' => $accessory->id, 'marked_inserted' => false]);

        return $accessory;
    }
}
