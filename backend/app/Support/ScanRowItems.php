<?php

namespace App\Support;

use App\Models\ScanDocumentRow;

/**
 * Rows of scan documents (مستندات المسح) shown as if they were equipment: the scanned text is
 * the serial number and the document's other columns are its fields. The scan page finds them
 * only when no equipment or box holds the code (LookupController).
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
     * Rows whose scanned text or any column is the code (or contains it), oldest first.
     *
     * @return list<array<string, mixed>>
     */
    public static function find(string $code, bool $exact, int $limit): array
    {
        $wanted = mb_strtolower($code);
        $matches = fn (?string $value) => $value !== null && $value !== '' && ($exact
            ? mb_strtolower(rtrim($value)) === $wanted
            : str_contains(mb_strtolower($value), $wanted));

        $found = [];
        // Cells are JSON (Arabic saved as \uXXXX), so they are compared here rather than in SQL
        foreach (ScanDocumentRow::with('document:id,columns')->orderBy('id')->lazy(500) as $row) {
            if (! $row->document) {
                continue;
            }
            if ($matches($row->code)) {
                $match = ['by' => 'serial', 'key' => null];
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
                'parent' => null,
                'photo_url' => $row->photo_url,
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
        $row->loadMissing(['document:id,columns', 'scannedBy:id,name']);
        $rowNo = ScanDocumentRow::where('scan_document_id', $row->scan_document_id)
            ->where(fn ($q) => $q->where('position', '<', $row->position)
                ->orWhere(fn ($q) => $q->where('position', $row->position)->where('id', '<=', $row->id)))
            ->count();

        return [
            'id' => $row->id,
            'serial_number' => $row->code,
            'display_name' => self::name($row),
            'row_no' => $rowNo,
            'fields' => self::fields($row),
            'photo_url' => $row->photo_url,
            'scanned_at' => $row->scanned_at?->toIso8601String(),
            'scanned_by' => $row->scannedBy?->name,
        ];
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
