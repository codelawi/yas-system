<?php

namespace App\Support;

use App\Models\ActivityLog;
use App\Models\Equipment;
use App\Models\ScanDocumentRow;
use Illuminate\Support\Collection;

/**
 * Scan document rows whose equipment was deleted while the row stayed in its document
 * (ScanDocumentRow::scopeEquipmentDeleted), with the equipment each one was. Deleted equipment
 * keeps its record, so what happened to a row is known and not guessed.
 */
class DeletedRowEquipment
{
    /**
     * The deleted equipment of these rows, by row id. Rows whose equipment is there are left out.
     *
     * @param  Collection<int, ScanDocumentRow>  $rows
     * @return Collection<int, Equipment>
     */
    public static function of(Collection $rows): Collection
    {
        if ($rows->isEmpty()) {
            return collect();
        }
        $deleted = ScanDocumentRow::query()->whereIn('scan_document_id', $rows->pluck('scan_document_id')->unique())->equipmentDeleted()->pluck('id')->flip();
        $rows = $rows->filter(fn (ScanDocumentRow $r) => $deleted->has($r->id));
        $units = Equipment::onlyTrashed()
            ->where(fn ($q) => $q->whereIn('id', $rows->pluck('equipment_id')->filter()->unique())
                ->orWhere(fn ($q) => $q->whereNull('parent_id')->whereIn('serial_number', $rows->whereNull('equipment_id')->pluck('code')->filter()->unique())))
            ->orderBy('deleted_at')
            ->get();
        $byId = $units->keyBy('id');
        // Deleted more than once: the last time
        $bySerial = $units->whereNull('parent_id')->keyBy(fn (Equipment $e) => mb_strtolower(trim((string) $e->serial_number)));

        return $rows->mapWithKeys(fn (ScanDocumentRow $r) => [
            $r->id => $r->equipment_id ? $byId->get($r->equipment_id) : $bySerial->get(mb_strtolower(trim((string) $r->code))),
        ])->filter();
    }

    /**
     * When each row's equipment was inserted, when it was deleted and by whom, by row id.
     *
     * @param  Collection<int, ScanDocumentRow>  $rows
     * @return Collection<int, array{inserted_at: ?string, deleted_at: string, deleted_by: ?string}>
     */
    public static function details(Collection $rows): Collection
    {
        $units = self::of($rows);
        $by = ActivityLog::query()->with('user:id,name')->where('action', 'deleted')
            ->whereIn('equipment_id', $units->pluck('id')->unique())->orderBy('id')->get()->keyBy('equipment_id');

        return $units->map(fn (Equipment $e) => [
            'inserted_at' => $e->created_at?->toIso8601String(),
            'deleted_at' => $e->deleted_at->toIso8601String(),
            'deleted_by' => $by->get($e->id)?->user?->name,
        ]);
    }

    /**
     * Writes on each row when its equipment was deleted (equipment_deleted_at, or null), for the document's page.
     *
     * @param  Collection<int, ScanDocumentRow>  $rows
     */
    public static function note(Collection $rows): void
    {
        $units = self::of($rows);
        foreach ($rows as $row) {
            $row->setAttribute('equipment_deleted_at', $units->get($row->id)?->deleted_at->toIso8601String());
        }
    }
}
