<?php

namespace Tests\Feature;

use App\Models\Custody;
use App\Models\Equipment;
use App\Models\EquipmentGroup;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class AvailabilityTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_kind_shows_how_many_there_are_how_many_are_out_and_with_whom(): void
    {
        $group = EquipmentGroup::create(['name' => 'كاميرا حرارية']);
        foreach (range(1, 3) as $i) {
            $units[] = Equipment::create(['serial_number' => "C{$i}", 'group_id' => $group->id]);
        }
        Equipment::create(['serial_number' => 'D1', 'name' => 'كاميرا مراقبة']);
        Equipment::create(['serial_number' => 'D2'])->syncFields([['key' => 'الاسم', 'value' => 'كاميرا مراقبه']]);
        Equipment::create(['serial_number' => 'X', 'name' => 'مولد']);
        Custody::create(['equipment_id' => $units[0]->id, 'holder' => 'سالم', 'handed_at' => now()]);
        Custody::create(['equipment_id' => $units[1]->id, 'holder' => 'سالم', 'handed_at' => now(), 'returned_at' => now()]);

        // Without a PIN: the numbers, not the people
        $this->getJson('/api/equipment/availability?q='.urlencode('كاميرا'))->assertOk()
            ->assertJsonCount(2, 'kinds')
            ->assertJsonPath('kinds.0.title', 'كاميرا حرارية')
            ->assertJsonPath('kinds.0.total', 3)->assertJsonPath('kinds.0.held', 1)->assertJsonPath('kinds.0.available', 2)
            ->assertJsonPath('kinds.0.holders', null)
            ->assertJsonPath('kinds.1.total', 2);

        Sanctum::actingAs(User::factory()->create());
        $this->getJson('/api/equipment/availability?q='.urlencode('حراريه'))->assertOk()
            ->assertJsonCount(1, 'kinds')->assertJsonPath('kinds.0.holders', [['holder' => 'سالم', 'count' => 1]]);
        $this->getJson('/api/equipment/availability?q=')->assertOk()->assertExactJson(['kinds' => []]);
    }
}
