<?php

namespace App\Support;

use App\Http\Controllers\Api\StocktakeController;
use App\Models\Equipment;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

/**
 * The scan document rows of equipment about to be deleted (and of their accessories): the rows
 * they were inserted from, and rows whose scanned text is their serial number or system label.
 * A main row comes with its accessory rows, as when it is deleted in its document.
 *
 * Phones do the same without a connection (documentRows in frontend/src/offlineData.js).
 */
class EquipmentRows
{
    /**
     * @param  list<int>  $ids
     * @return Collection<int, ScanDocumentRow>
     */
    public static function of(array $ids): Collection
    {
        $units = Equipment::query()->whereIn('id', $ids)->orWhereIn('parent_id', $ids)->get(['id', 'parent_id', 'serial_number']);
        $unitIds = $units->modelKeys();
        $serials = self::serials($units);

        $rows = ScanDocumentRow::query()
            ->whereIn('equipment_id', $unitIds)
            ->orWhere(fn ($q) => $q->whereNull('equipment_id')
                ->where(fn ($q) => $q->whereIn('code', array_values($serials))->orWhere('code', 'like', '%/eq/%')))
            ->get()
            ->filter(fn (ScanDocumentRow $row) => $row->equipment_id !== null
                || isset($serials[mb_strtolower(StocktakeController::serialFromCode((string) $row->code))]));

        $children = ScanDocumentRow::query()->whereIn('parent_id', $rows->modelKeys())->get();

        return $rows->merge($children)->values();
    }

    /**
     * How many rows there are, by document.
     *
     * @param  list<int>  $ids
     * @return array{rows: int, documents: list<array{id: int, title: string, rows: int}>}
     */
    public static function summary(array $ids): array
    {
        $counts = self::of($ids)->countBy('scan_document_id');

        return [
            'rows' => $counts->sum(),
            'documents' => ScanDocument::query()->whereIn('id', $counts->keys())->orderBy('id')->get(['id', 'title'])
                ->map(fn (ScanDocument $d) => ['id' => $d->id, 'title' => $d->title, 'rows' => $counts[$d->id]])->all(),
        ];
    }

    /** Deletes these rows, their photos once that is certain, and tells the open documents. */
    public static function delete(Collection $rows): void
    {
        if ($rows->isEmpty()) {
            return;
        }
        $photos = $rows->pluck('photo_path')->filter()->values()->all();
        ScanDocumentRow::query()->whereKey($rows->modelKeys())->delete();
        ScanDocument::query()->whereIn('id', $rows->pluck('scan_document_id')->unique())->increment('revision');
        if ($photos) {
            DB::afterCommit(fn () => Storage::delete($photos));
        }
    }

    /**
     * Serial numbers that mean these units, by the number in lower case. An accessory's number can
     * repeat: it counts only when no other equipment has it.
     *
     * @param  Collection<int, Equipment>  $units
     * @return array<string, string>
     */
    private static function serials(Collection $units): array
    {
        $named = $units->filter(fn (Equipment $e) => trim((string) $e->serial_number) !== '');
        $key = fn (Equipment $e) => mb_strtolower(trim($e->serial_number));
        $mains = $named->whereNull('parent_id')->keyBy($key);
        $accessories = $named->whereNotNull('parent_id')->keyBy($key)->diffKeys($mains);
        $others = Equipment::query()->whereIn('serial_number', $accessories->pluck('serial_number')->all())
            ->whereNotIn('id', $units->modelKeys())->get(['id', 'serial_number'])->keyBy($key);

        return $mains->toBase()->merge($accessories->diffKeys($others))->map(fn (Equipment $e) => trim($e->serial_number))->all();
    }
}
