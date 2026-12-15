<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Custody;
use App\Models\Equipment;
use App\Services\WordTableParser;
use Illuminate\Http\Request;

/**
 * «كم موجود؟»: how many there are of a kind of equipment, how many are handed out and with whom.
 * A kind is a group, or the equipment without a group that has the same name. A phone without a
 * connection answers the same from its copy (frontend/src/offlineData.js: availability).
 */
class AvailabilityController extends Controller
{
    private const LIMIT = 50;

    /**
     * Who holds them is only for someone who entered a PIN.
     *
     * @return array{kinds: list<array{key: string, title: string, group_id: int|null, total: int, held: int, available: int, holders: list<array{holder: string, count: int}>|null}>}
     */
    public function __invoke(Request $request): array
    {
        $q = WordTableParser::normalize($request->query('q'));
        if ($q === '') {
            return ['kinds' => []];
        }
        $authed = $request->user('sanctum') !== null;
        $held = Custody::open()->orderBy('id')->pluck('holder', 'equipment_id');

        $kinds = [];
        Equipment::with(['group:id,name', 'fields'])->select(['id', 'name', 'group_id'])->orderBy('id')
            ->chunk(1000, function ($units) use (&$kinds, $q, $held) {
                foreach ($units as $unit) {
                    $title = trim((string) ($unit->group ? $unit->group->name : EquipmentController::displayName($unit)));
                    $name = WordTableParser::normalize($title);
                    if ($name === '' || ! str_contains($name, $q)) {
                        continue;
                    }
                    $key = $unit->group ? 'g'.$unit->group->id : 'n'.$name;
                    $kinds[$key] ??= ['key' => $key, 'title' => $title, 'group_id' => $unit->group?->id, 'total' => 0, 'held' => 0, 'holders' => []];
                    $kinds[$key]['total']++;
                    if ($held->has($unit->id)) {
                        $holder = (string) $held[$unit->id];
                        $kinds[$key]['held']++;
                        $kinds[$key]['holders'][$holder] = ($kinds[$key]['holders'][$holder] ?? 0) + 1;
                    }
                }
            });

        $list = array_values($kinds);
        usort($list, fn (array $a, array $b) => $b['total'] <=> $a['total'] ?: strcmp($a['title'], $b['title']));

        return ['kinds' => array_map(function (array $kind) use ($authed) {
            $holders = [];
            foreach ($kind['holders'] as $holder => $count) {
                $holders[] = ['holder' => (string) $holder, 'count' => $count];
            }
            usort($holders, fn (array $a, array $b) => $b['count'] <=> $a['count'] ?: strcmp($a['holder'], $b['holder']));

            return ['available' => $kind['total'] - $kind['held'], 'holders' => $authed ? $holders : null] + $kind;
        }, array_slice($list, 0, self::LIMIT))];
    }
}
