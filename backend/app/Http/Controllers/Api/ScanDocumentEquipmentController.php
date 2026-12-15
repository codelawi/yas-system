<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ActivityLog;
use App\Models\Equipment;
use App\Models\EquipmentGroup;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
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
 * the system already has (overwrite or skip) and rows inserted before. Inserted rows keep the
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
                // Inserted by this document before, or a serial number the system already has
                'status' => ! $equipment ? 'new' : ($row->equipment_id === $equipment->id ? 'inserted' : 'existing'),
                'equipment' => $equipment ? [
                    'id' => $equipment->id,
                    'display_name' => EquipmentController::displayName($equipment),
                    'fields' => $equipment->fieldList(),
                ] : null,
                'accessories' => $children->get($row->id, collect())->map(fn (ScanDocumentRow $child) => [
                    'row_id' => $child->id,
                    'serial' => $this->serial($child),
                    'name' => ScanRowItems::name($child),
                    'fields' => ScanRowItems::fields($child),
                ])->values()->all(),
            ];
        }

        return ['document' => ['id' => $scanDocument->id, 'title' => $scanDocument->title], 'items' => $items, 'no_code' => $noCode];
    }

    /**
     * Inserts the rows chosen in the review. Overwriting keeps the equipment's other fields: the
     * document's columns only replace the fields with the same names.
     *
     * @return array{created: int, updated: int, skipped: int, accessories: int}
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
            'items.*.action' => ['required', Rule::in(['create', 'overwrite', 'skip'])],
        ]);
        $userId = $request->user()->id;
        $actions = collect($data['items'])->pluck('action', 'row_id');
        $counts = ['created' => 0, 'updated' => 0, 'skipped' => 0, 'accessories' => 0];
        $group = null;

        DB::transaction(function () use ($scanDocument, $data, $actions, $userId, &$counts, &$group) {
            // Inserted by two people at once: the second waits, then finds the equipment already there
            ScanDocument::query()->whereKey($scanDocument->id)->lockForUpdate()->first();
            $group = ! empty($data['group_from_title'])
                ? $this->titleGroup($scanDocument, $userId)
                : (isset($data['group_id']) ? EquipmentGroup::find($data['group_id']) : null);

            [$mains, $children] = $this->rows($scanDocument);
            $existing = $this->existingMain($mains);

            foreach ($mains as $row) {
                $serial = $this->serial($row);
                $action = $actions->get($row->id, 'skip');
                if ($serial === null || $action === 'skip') {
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
                $row->update(['equipment_id' => $equipment->id]);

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
            $row->update(['equipment_id' => $same->id]);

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
        $row->update(['equipment_id' => $accessory->id]);

        return $accessory;
    }
}
