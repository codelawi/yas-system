<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Box;
use App\Models\Equipment;
use App\Models\ScanDocumentRow;
use App\Support\CodeText;
use App\Support\ScanRowItems;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Illuminate\Support\LazyCollection;

/**
 * Finds what a scanned code belongs to, for codes that are not the system's own labels, such
 * as a Data Matrix code printed on equipment by its maker or a number read by the camera: equipment
 * (main or accessory) whose serial number or any field is that code, or a box whose number or name
 * is. With ?scope=all (the default) rows of scan documents are looked up too
 * (App\Support\ScanRowItems), listed after the equipment and boxes and shown like equipment;
 * ?scope=equipment leaves them out.
 *
 * Each way of looking is tried only when the one before found nothing, and `how` says which did:
 *   exact     the code as it is
 *   spaces    the same once spaces are set aside, on both sides
 *   contains  values that contain the code
 *   parts     one group of the code (0056 in "142 0971 0056 2023"): serial numbers, else fields
 *   inside    serial numbers found inside the code, wherever its spaces are
 *
 * The phone's service worker (frontend/src/sw.js) answers the same way from its saved copy, so
 * keep the two in step.
 */
class LookupController extends Controller
{
    /** At most this many equipment and this many boxes. */
    private const LIMIT = 30;

    /** Shorter codes are only looked up exactly ("contains 1" would match everything). */
    private const MIN_CONTAINS = 3;

    /** Shorter serial numbers are not looked for inside a code. */
    private const MIN_INSIDE = 4;

    /** A group of the code found in more fields than this says nothing. */
    private const FEW = 5;

    /**
     * The rows of scan documents, read once for every way of looking.
     *
     * @var LazyCollection<int, ScanDocumentRow>|null
     */
    private ?LazyCollection $scanRows = null;

    /** What the scan page looks in: equipment and boxes only, or scan documents too. */
    public const SCOPES = ['equipment', 'all'];

    public function show(Request $request): array
    {
        $code = trim((string) $request->query('code', ''));
        if ($code === '') {
            return ['code' => '', 'matches' => []];
        }

        $scope = in_array($request->query('scope'), self::SCOPES, true) ? $request->query('scope') : 'all';

        foreach ($this->ways($code) as $how => $find) {
            $matches = $find($scope === 'all');
            if ($matches) {
                return ['code' => $code, 'scope' => $scope, 'how' => $how, 'matches' => $matches];
            }
        }

        return ['code' => $code, 'scope' => $scope, 'how' => null, 'matches' => []];
    }

    /**
     * The ways of looking, in order. Each takes whether scan documents are looked in.
     *
     * @return array<string, callable(bool): list<array<string, mixed>>>
     */
    private function ways(string $code): array
    {
        $wanted = mb_strtolower($code);
        $squeezed = CodeText::squeeze($code);
        $tight = mb_strtolower($squeezed);
        $bare = fn (?string $value) => mb_strtolower(CodeText::squeeze((string) $value));
        $like = fn (string $text) => '%'.str_replace(['%', '_'], ['\%', '\_'], $text).'%';
        $tightColumn = fn (string $column) => "replace({$column}, ' ', '')";
        $long = mb_strlen($code) >= self::MIN_CONTAINS;

        return array_filter([
            'exact' => fn (bool $rows) => $this->find(
                fn (Builder $q, string $column) => $q->where($column, $code),
                fn (string $value) => mb_strtolower(rtrim($value)) === $wanted, $rows),
            'spaces' => $squeezed === '' ? null : fn (bool $rows) => $this->find(
                fn (Builder $q, string $column) => $q->whereRaw($tightColumn($column).' = ?', [$squeezed]),
                fn (string $value) => $bare($value) === $tight, $rows),
            'contains' => ! $long ? null : fn (bool $rows) => $this->find(
                fn (Builder $q, string $column) => $q->where(fn (Builder $w) => $w->where($column, 'like', $like($code))
                    ->orWhereRaw($tightColumn($column).' like ?', [$like($squeezed)])),
                fn (string $value) => str_contains(mb_strtolower($value), $wanted) || str_contains($bare($value), $tight), $rows),
            'parts' => fn (bool $rows) => $this->findParts(CodeText::parts($code), $rows),
            'inside' => mb_strlen($squeezed) <= self::MIN_INSIDE ? null : fn (bool $rows) => $this->findInside($squeezed, $rows),
        ]);
    }

    /**
     * What one of the code's groups is: by serial number first; a group found in a field counts
     * only when few have it (a year is in many).
     *
     * @param  list<string>  $parts
     * @return list<array<string, mixed>>
     */
    private function findParts(array $parts, bool $rows): array
    {
        $one = fn (string $part, bool $serialOnly) => $this->find(
            fn (Builder $q, string $column) => $q->where($column, $part),
            fn (string $value) => mb_strtolower(rtrim($value)) === mb_strtolower($part), $rows, $serialOnly);
        $join = fn (Collection $lists) => $lists->flatten(1)->unique(fn (array $m) => $m['type'].$m['id'])->take(self::LIMIT)->values()->all();

        return $join(collect($parts)->map(fn (string $part) => $one($part, true)))
            ?: $join(collect($parts)->map(fn (string $part) => $one($part, false))->filter(fn (array $found) => count($found) <= self::FEW));
    }

    /**
     * Serial numbers inside the code, the longest first; one that is only a piece of a longer one
     * found is left out.
     *
     * @return list<array<string, mixed>>
     */
    private function findInside(string $squeezed, bool $rows): array
    {
        $tight = mb_strtolower($squeezed);
        $serial = fn (array $m) => mb_strtolower(CodeText::squeeze((string) ($m['serial_number'] ?? $m['number'] ?? '')));
        $matches = function (string $value) use ($tight): bool {
            $bare = mb_strtolower(CodeText::squeeze($value));

            return mb_strlen($bare) >= self::MIN_INSIDE && str_contains($tight, $bare);
        };
        $found = collect($this->find(
            fn (Builder $q, string $column) => $q->whereRaw("length(replace({$column}, ' ', '')) >= ?", [self::MIN_INSIDE])
                ->whereRaw("instr(?, replace({$column}, ' ', '')) > 0", [$squeezed]),
            $matches, $rows, true));
        $serials = $found->map($serial)->unique();

        return $found->reject(fn (array $m) => $serials->contains(fn (string $other) => $other !== $serial($m) && str_contains($other, $serial($m))))
            ->sortByDesc(fn (array $m) => mb_strlen($serial($m)))->values()->all();
    }

    /** A scan document row found by the lookup, shown as an equipment page (/row/<id>). */
    public function row(ScanDocumentRow $row): array
    {
        return ScanRowItems::page($row);
    }

    /**
     * Equipment and boxes, then scan document rows. `$test` picks by a column in the database,
     * `$matches` tells which value it was, compared as MySQL does (case ignored).
     *
     * @param  callable(Builder, string): Builder  $test
     * @param  callable(string): bool  $matches
     * @return list<array<string, mixed>>
     */
    private function find(callable $test, callable $matches, bool $rows, bool $serialOnly = false): array
    {
        // Main equipment before accessories, as a scanned label does
        $equipment = Equipment::with(['fields', 'group:id,name', 'parent:id,serial_number,name,category,group_id', 'parent.fields', 'parent.group:id,name'])
            ->where(fn (Builder $q) => $q->where(fn (Builder $n) => $test($n, 'serial_number'))
                ->when(! $serialOnly, fn (Builder $q) => $q->orWhereHas('fields', fn (Builder $f) => $test($f, 'value'))))
            ->orderByRaw('parent_id is not null')
            ->orderBy('id')
            ->limit(self::LIMIT)
            ->get();
        $boxes = Box::where(fn (Builder $q) => $q->where(fn (Builder $n) => $test($n, 'number'))
            ->when(! $serialOnly, fn (Builder $q) => $q->orWhere(fn (Builder $n) => $test($n, 'name'))))
            ->orderBy('id')
            ->limit(self::LIMIT)
            ->get();

        $is = fn (?string $value) => $value !== null && $matches($value);

        return [
            ...$equipment->map(function (Equipment $e) use ($is) {
                $field = $e->fields->first(fn ($f) => $is($f->value));

                return [
                    'type' => 'equipment',
                    'id' => $e->id,
                    'serial_number' => $e->serial_number,
                    'display_name' => EquipmentController::displayName($e),
                    'category' => $e->category,
                    'parent' => $e->parent?->only(['id', 'serial_number', 'name', 'display_name', 'category']),
                    'photo_url' => $e->photoUrl(),
                    'match' => $is($e->serial_number) || ! $field
                        ? ['by' => 'serial', 'key' => null]
                        : ['by' => 'field', 'key' => $field->key],
                ];
            }),
            ...$boxes->map(fn (Box $b) => [
                'type' => 'box',
                'id' => $b->id,
                'number' => $b->number,
                'name' => $b->name,
                'match' => ['by' => $is($b->number) ? 'number' : 'name', 'key' => null],
            ]),
            ...($rows ? ScanRowItems::find($this->scanRows ??= ScanRowItems::all(), $matches, self::LIMIT, $serialOnly) : []),
        ];
    }
}
