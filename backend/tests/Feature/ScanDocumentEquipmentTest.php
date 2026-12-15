<?php

namespace Tests\Feature;

use App\Models\Box;
use App\Models\Equipment;
use App\Models\EquipmentGroup;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
use App\Models\ScanFolder;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class ScanDocumentEquipmentTest extends TestCase
{
    use RefreshDatabase;

    private ScanDocument $document;

    protected function setUp(): void
    {
        parent::setUp();
        $this->document = ScanDocument::create([
            'scan_folder_id' => ScanFolder::create(['name' => 'مجلد'])->id,
            'title' => 'جرد المستودع',
            'columns' => [
                ['key' => 'no', 'label' => 'ت'],
                ['key' => 'code', 'label' => 'النص الممسوح'],
                ['key' => 'c_name', 'label' => 'الاسم'],
                ['key' => 'notes', 'label' => 'ملاحظات'],
            ],
        ]);
    }

    private function row(?string $code, array $cells = [], ?ScanDocumentRow $parent = null): ScanDocumentRow
    {
        $position = (int) $this->document->rows()->max('position') + 1;

        return ScanDocumentRow::create(['scan_document_id' => $this->document->id, 'parent_id' => $parent?->id, 'position' => $position, 'code' => $code, 'cells' => $cells]);
    }

    private function url(): string
    {
        return "/api/scan-documents/{$this->document->id}/equipment";
    }

    public function test_inserting_needs_a_pin(): void
    {
        $this->getJson($this->url())->assertUnauthorized();
        $this->postJson($this->url(), ['items' => []])->assertUnauthorized();
    }

    public function test_the_review_lists_new_and_existing_rows_and_counts_rows_without_text(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $pump = $this->row('P-1', ['c_name' => 'مضخة']);
        $this->row('H-1', ['c_name' => 'خرطوم'], $pump);
        $this->row('EX-1');
        $this->row(null, ['notes' => 'مكتوب باليد']);
        $existing = Equipment::create(['serial_number' => 'EX-1']);

        $this->getJson($this->url())
            ->assertOk()
            ->assertJsonPath('no_code', 1)
            ->assertJsonCount(2, 'items')
            ->assertJsonPath('items.0.serial', 'P-1')
            ->assertJsonPath('items.0.status', 'new')
            ->assertJsonPath('items.0.name', 'مضخة')
            ->assertJsonPath('items.0.accessories.0.serial', 'H-1')
            ->assertJsonPath('items.1.status', 'existing')
            ->assertJsonPath('items.1.equipment.id', $existing->id);
    }

    public function test_rows_become_equipment_with_their_accessories_and_are_marked_inserted(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $group = EquipmentGroup::create(['name' => 'مضخات']);
        $pump = $this->row('P-1', ['c_name' => 'مضخة', 'notes' => 'سليمة']);
        $hose = $this->row('H-1', ['c_name' => 'خرطوم'], $pump);
        $typed = $this->row(null, ['c_name' => 'حقيبة'], $pump);

        $this->postJson($this->url(), ['group_id' => $group->id, 'items' => [['row_id' => $pump->id, 'action' => 'create']]])
            ->assertOk()
            ->assertExactJson(['created' => 1, 'updated' => 0, 'skipped' => 0, 'accessories' => 2, 'group' => ['id' => $group->id, 'name' => 'مضخات']]);

        $equipment = Equipment::where('serial_number', 'P-1')->firstOrFail();
        $this->assertSame($group->id, $equipment->group_id);
        $this->assertSame([['key' => 'الاسم', 'value' => 'مضخة'], ['key' => 'ملاحظات', 'value' => 'سليمة']], $equipment->fieldList());
        $this->assertEqualsCanonicalizing(['H-1', null], $equipment->accessories()->pluck('serial_number')->all());
        $this->assertSame('خرطوم', $equipment->accessories()->where('serial_number', 'H-1')->value('name'));
        $this->assertSame($equipment->id, $pump->fresh()->equipment_id);
        $this->assertNotNull($hose->fresh()->equipment_id);
        $this->assertNotNull($typed->fresh()->equipment_id);

        // Inserting again: the row shows as inserted, and nothing is added twice
        $this->getJson($this->url())->assertJsonPath('items.0.status', 'inserted');
        $this->postJson($this->url(), ['items' => [['row_id' => $pump->id, 'action' => 'overwrite']]])
            ->assertJsonPath('updated', 1)->assertJsonPath('accessories', 0);
        $this->assertSame(2, $equipment->accessories()->count());
    }

    public function test_existing_equipment_is_skipped_or_overwritten_keeping_its_other_fields(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $equipment = Equipment::create(['serial_number' => 'EX-1']);
        $equipment->syncFields([['key' => 'الشركة', 'value' => 'LUKAS'], ['key' => 'ملاحظات', 'value' => 'قديمة']]);
        $box = Box::create(['number' => '5']);
        $box->equipment()->attach($equipment->id);
        $row = $this->row('EX-1', ['notes' => 'جديدة']);
        $this->row('ACC-9', [], $row);

        $this->postJson($this->url(), ['items' => [['row_id' => $row->id, 'action' => 'create']]])
            ->assertJsonPath('created', 0)->assertJsonPath('skipped', 1);
        $this->assertSame('قديمة', $equipment->fresh()->fields->firstWhere('key', 'ملاحظات')->value);

        $this->postJson($this->url(), ['items' => [['row_id' => $row->id, 'action' => 'overwrite']]])
            ->assertJsonPath('updated', 1)->assertJsonPath('accessories', 1);
        $this->assertSame([['key' => 'الشركة', 'value' => 'LUKAS'], ['key' => 'ملاحظات', 'value' => 'جديدة']], $equipment->fresh()->fieldList());
        // The new accessory goes into the main equipment's box
        $this->assertSame([$box->id], Equipment::where('serial_number', 'ACC-9')->firstOrFail()->boxes()->pluck('boxes.id')->all());
    }

    public function test_a_group_named_after_the_document_is_made_or_reused(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $first = $this->row('G-1');

        $group = $this->postJson($this->url(), ['group_from_title' => true, 'items' => [['row_id' => $first->id, 'action' => 'create']]])
            ->assertOk()->assertJsonPath('group.name', 'جرد المستودع')->json('group');
        $this->assertSame($group['id'], Equipment::where('serial_number', 'G-1')->value('group_id'));

        // Inserting again uses the same group, not a second one
        $second = $this->row('G-2');
        $this->postJson($this->url(), ['group_from_title' => true, 'items' => [['row_id' => $second->id, 'action' => 'create']]])
            ->assertJsonPath('group.id', $group['id']);
        $this->assertSame(1, EquipmentGroup::count());
        $this->assertSame($group['id'], Equipment::where('serial_number', 'G-2')->value('group_id'));
    }

    public function test_the_folder_says_how_many_of_each_documents_rows_were_inserted(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $first = $this->row('F-1');
        $this->row('F-2');
        $this->row('F-ACC', [], $first);
        $this->row(null);
        $folder = "/api/scan-folders/{$this->document->scan_folder_id}";

        $this->getJson($folder)->assertJsonPath('documents.0.main_rows_count', 2)->assertJsonPath('documents.0.inserted_count', 0);
        $this->postJson($this->url(), ['items' => [['row_id' => $first->id, 'action' => 'create']]])->assertOk();
        $this->getJson($folder)->assertJsonPath('documents.0.main_rows_count', 2)->assertJsonPath('documents.0.inserted_count', 1);
    }

    public function test_chosen_rows_are_marked_inserted_and_linked_to_equipment_with_their_serial(): void
    {
        $this->postJson($this->markUrl(), ['row_ids' => [1], 'inserted' => true])->assertUnauthorized();
        Sanctum::actingAs(User::factory()->create());
        $known = $this->row('P-1');
        $hose = $this->row('h-1', [], $known);
        $named = $this->row(null, ['c_name' => 'مفتاح'], $known);
        $unknown = $this->row('GONE-1');
        $left = $this->row('P-2');
        $blank = $this->row(null);
        $pump = Equipment::create(['serial_number' => 'P-1']);
        $accessory = Equipment::create(['parent_id' => $pump->id, 'serial_number' => 'H-1']);
        Equipment::create(['serial_number' => 'P-2']);

        $this->postJson($this->markUrl(), ['row_ids' => [$known->id, $unknown->id, $blank->id, 99999], 'inserted' => true])
            ->assertOk()
            ->assertJsonPath('marked', 2)
            ->assertJsonPath('linked', 1)
            ->assertJsonCount(6, 'rows')
            ->assertJsonPath('rows.3.marked_inserted', true);

        $this->assertSame($pump->id, $known->fresh()->equipment_id);
        $this->assertFalse($known->fresh()->marked_inserted);
        $this->assertSame($accessory->id, $hose->fresh()->equipment_id);
        $this->assertTrue($named->fresh()->marked_inserted);
        $this->assertTrue($unknown->fresh()->marked_inserted);
        $this->assertNull($left->fresh()->equipment_id);
        $this->assertFalse($blank->fresh()->marked_inserted);
        $this->assertSame(3, Equipment::count());

        $this->getJson('/api/scan-folders/'.$this->document->scan_folder_id)
            ->assertJsonPath('documents.0.main_rows_count', 3)
            ->assertJsonPath('documents.0.inserted_count', 2);
        // The review does not offer a marked row as new
        $this->getJson($this->url())->assertJsonPath('items.1.status', 'marked');
    }

    public function test_the_mark_is_taken_off_and_replaced_by_the_link_when_the_row_is_inserted(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $row = $this->row('A-1');
        $mark = fn (bool $inserted) => $this->postJson($this->markUrl(), ['row_ids' => [$row->id], 'inserted' => $inserted])->assertOk();

        $mark(true);
        $mark(false);
        $this->assertFalse($row->fresh()->marked_inserted);

        $mark(true);
        $this->postJson($this->url(), ['items' => [['row_id' => $row->id, 'action' => 'create']]])->assertOk()->assertJsonPath('created', 1);
        $this->assertNotNull($row->fresh()->equipment_id);
        $this->assertFalse($row->fresh()->marked_inserted);

        $mark(false);
        $this->assertNull($row->fresh()->equipment_id);
        $this->assertSame(1, Equipment::count());
    }

    private function markUrl(): string
    {
        return "/api/scan-documents/{$this->document->id}/inserted";
    }
}
