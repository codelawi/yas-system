<?php

namespace Tests\Feature;

use App\Models\Box;
use App\Models\Equipment;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
use App\Models\ScanFolder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ScanLookupTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_makers_code_saved_in_a_field_finds_its_equipment_or_accessory(): void
    {
        $main = Equipment::create(['serial_number' => 'LK-1', 'name' => 'حبل']);
        $main->syncFields([['key' => 'Data Matrix', 'value' => '0104012345678901']]);
        $accessory = Equipment::create(['serial_number' => null, 'parent_id' => $main->id, 'name' => 'حزام']);
        $accessory->syncFields([['key' => 'كود المصنع', 'value' => 'PZ7781234']]);

        $this->getJson('/api/lookup?code=0104012345678901')
            ->assertOk()
            ->assertJsonPath('code', '0104012345678901')
            ->assertJsonCount(1, 'matches')
            ->assertJsonPath('matches.0.type', 'equipment')
            ->assertJsonPath('matches.0.id', $main->id)
            ->assertJsonPath('matches.0.display_name', 'حبل')
            ->assertJsonPath('matches.0.match', ['by' => 'field', 'key' => 'Data Matrix']);

        $this->getJson('/api/lookup?code='.urlencode('  PZ7781234 '))
            ->assertJsonPath('code', 'PZ7781234')
            ->assertJsonCount(1, 'matches')
            ->assertJsonPath('matches.0.id', $accessory->id)
            ->assertJsonPath('matches.0.serial_number', null)
            ->assertJsonPath('matches.0.parent.id', $main->id)
            ->assertJsonPath('matches.0.match.key', 'كود المصنع');
    }

    public function test_a_serial_number_lists_the_main_equipment_before_its_accessories(): void
    {
        $main = Equipment::create(['serial_number' => 'SN-500']);
        $accessory = Equipment::create(['serial_number' => 'SN-500', 'parent_id' => $main->id]);
        Equipment::create(['serial_number' => 'SN-500-B']);
        Equipment::create(['serial_number' => 'SN-500'])->delete();

        $matches = $this->getJson('/api/lookup?code=SN-500')->json('matches');

        $this->assertSame([$main->id, $accessory->id], array_column($matches, 'id'));
        $this->assertSame(['by' => 'serial', 'key' => null], $matches[0]['match']);
    }

    public function test_only_when_nothing_is_exactly_the_code_those_containing_it_are_listed(): void
    {
        $exact = Equipment::create(['serial_number' => 'A-1']);
        $exact->syncFields([['key' => 'كود', 'value' => 'XY-900']]);
        $containing = Equipment::create(['serial_number' => 'A-2']);
        $containing->syncFields([['key' => 'ملاحظات', 'value' => "رقم المصنع XY-900-7\nسطر آخر"]]);
        Box::create(['number' => '12', 'name' => 'صندوق XY-900-7']);

        $this->assertSame([$exact->id], array_column($this->getJson('/api/lookup?code=XY-900')->json('matches'), 'id'));

        $matches = $this->getJson('/api/lookup?code=XY-900-7')->json('matches');
        $this->assertSame(['equipment', 'box'], array_column($matches, 'type'));
        $this->assertSame($containing->id, $matches[0]['id']);
        $this->assertSame(['by' => 'field', 'key' => 'ملاحظات'], $matches[0]['match']);
        $this->assertSame(['by' => 'name', 'key' => null], $matches[1]['match']);
    }

    public function test_boxes_are_found_by_number_or_name(): void
    {
        $box = Box::create(['number' => 'B-7', 'name' => 'إسعافات', 'weight' => 3]);

        $this->getJson('/api/lookup?code=B-7')
            ->assertJsonCount(1, 'matches')
            ->assertJsonPath('matches.0', ['type' => 'box', 'id' => $box->id, 'number' => 'B-7', 'name' => 'إسعافات', 'match' => ['by' => 'number', 'key' => null]]);
        $this->getJson('/api/lookup?code='.urlencode('إسعافات'))->assertJsonPath('matches.0.match.by', 'name');
    }

    public function test_short_or_empty_codes_are_only_looked_up_exactly(): void
    {
        Equipment::create(['serial_number' => 'Q12345']);

        $this->getJson('/api/lookup?code=12')->assertJsonCount(0, 'matches');
        $this->getJson('/api/lookup?code=123')->assertJsonCount(1, 'matches');
        $this->getJson('/api/lookup?code=')->assertExactJson(['code' => '', 'matches' => []]);
        $this->getJson('/api/lookup?code=NOTHING-HERE')->assertExactJson(['code' => 'NOTHING-HERE', 'scope' => 'all', 'how' => null, 'matches' => []]);
    }

    /** A document with a name column and a notes column, holding one scanned row. */
    private function scannedRow(string $code, array $cells = []): ScanDocumentRow
    {
        $document = ScanDocument::create([
            'scan_folder_id' => ScanFolder::create(['name' => 'مجلد'])->id,
            'title' => 'مسح',
            'columns' => [
                ['key' => 'no', 'label' => 'ت'],
                ['key' => 'code', 'label' => 'النص الممسوح'],
                ['key' => 'c_name', 'label' => 'الاسم'],
                ['key' => 'notes', 'label' => 'ملاحظات'],
                ['key' => 'scanned_at', 'label' => 'وقت المسح'],
            ],
        ]);

        return ScanDocumentRow::create(['scan_document_id' => $document->id, 'position' => 1, 'code' => $code, 'cells' => $cells, 'scanned_at' => now()]);
    }

    public function test_a_code_found_only_in_a_scan_document_is_shown_as_equipment(): void
    {
        $row = $this->scannedRow('DM-7781', ['c_name' => 'مضخة يدوية', 'notes' => 'رقم المصنع PZ-55']);

        $this->getJson('/api/lookup?code=dm-7781')
            ->assertOk()
            ->assertJsonCount(1, 'matches')
            ->assertJsonPath('matches.0.type', 'row')
            ->assertJsonPath('matches.0.id', $row->id)
            ->assertJsonPath('matches.0.serial_number', 'DM-7781')
            ->assertJsonPath('matches.0.display_name', 'مضخة يدوية')
            ->assertJsonPath('matches.0.match', ['by' => 'serial', 'key' => null]);

        // Any column counts, exactly first and then containing
        $this->getJson('/api/lookup?code=PZ-55')
            ->assertJsonCount(1, 'matches')
            ->assertJsonPath('matches.0.match', ['by' => 'field', 'key' => 'ملاحظات']);

        $this->getJson('/api/scan-rows/'.$row->id)
            ->assertOk()
            ->assertJsonPath('serial_number', 'DM-7781')
            ->assertJsonPath('display_name', 'مضخة يدوية')
            ->assertJsonPath('row_no', 1)
            ->assertJsonPath('fields', [['key' => 'الاسم', 'value' => 'مضخة يدوية'], ['key' => 'ملاحظات', 'value' => 'رقم المصنع PZ-55']]);
    }

    public function test_scan_document_rows_are_listed_after_equipment_and_boxes(): void
    {
        $row = $this->scannedRow('LK-9');
        $equipment = Equipment::create(['serial_number' => 'LK-9']);

        $matches = $this->getJson('/api/lookup?code=LK-9')->assertJsonPath('scope', 'all')->json('matches');
        $this->assertSame([['equipment', $equipment->id], ['row', $row->id]], array_map(fn ($m) => [$m['type'], $m['id']], $matches));
        $this->assertSame(['id' => $row->scan_document_id, 'title' => 'مسح', 'folder' => 'مجلد'], $matches[1]['document']);

        // An exact row beats equipment that only contains the code
        $exact = $this->scannedRow('LK-90');
        Equipment::create(['serial_number' => 'LK-901']);
        $this->assertSame([$exact->id], array_column($this->getJson('/api/lookup?code=LK-90')->json('matches'), 'id'));

        // The row's page names its document, to open the row in its table
        $this->getJson('/api/scan-rows/'.$row->id)->assertJsonPath('document.title', 'مسح')->assertJsonPath('document.folder', 'مجلد');
    }

    public function test_the_equipment_scope_leaves_scan_documents_out(): void
    {
        $this->scannedRow('LK-9');
        $this->scannedRow('ONLY-IN-DOC');
        $equipment = Equipment::create(['serial_number' => 'LK-9']);

        $matches = $this->getJson('/api/lookup?scope=equipment&code=LK-9')->assertJsonPath('scope', 'equipment')->json('matches');
        $this->assertSame([['equipment', $equipment->id]], array_map(fn ($m) => [$m['type'], $m['id']], $matches));

        // Not even when nothing else holds the code
        $this->getJson('/api/lookup?scope=equipment&code=ONLY-IN-DOC')->assertJsonCount(0, 'matches');
        // An unknown scope looks everywhere
        $this->getJson('/api/lookup?scope=x&code=ONLY-IN-DOC')->assertJsonPath('scope', 'all')->assertJsonCount(1, 'matches');
    }

    public function test_an_accessory_row_opens_like_an_accessory_and_its_main_row_lists_it(): void
    {
        $main = $this->scannedRow('MAIN-1', ['c_name' => 'وحدة القص', 'notes' => 'دفعة 77']);
        $accessory = ScanDocumentRow::create(['scan_document_id' => $main->scan_document_id, 'parent_id' => $main->id, 'position' => 2, 'code' => 'ACC-1', 'cells' => ['notes' => 'دفعة 77', 'c_name' => 'خرطوم']]);

        $this->getJson('/api/lookup?code=ACC-1')
            ->assertJsonPath('matches.0.id', $accessory->id)
            ->assertJsonPath('matches.0.parent', ['id' => $main->id, 'serial_number' => 'MAIN-1', 'display_name' => 'وحدة القص']);
        // Main rows come first, as equipment
        $this->assertSame([$main->id, $accessory->id], array_column($this->getJson('/api/lookup?code='.urlencode('دفعة'))->json('matches'), 'id'));

        $this->getJson('/api/scan-rows/'.$main->id)
            ->assertJsonPath('parent', null)
            ->assertJsonPath('accessories.0.id', $accessory->id)
            ->assertJsonPath('accessories.0.display_name', 'خرطوم');
        $this->getJson('/api/scan-rows/'.$accessory->id)
            ->assertJsonPath('row_no', '1-1')
            ->assertJsonPath('parent.id', $main->id)
            ->assertJsonPath('accessories', []);
    }

    public function test_a_number_read_with_other_spaces_or_among_other_groups_is_found(): void
    {
        $part = Equipment::create(['serial_number' => '0056']);
        $spaced = Equipment::create(['serial_number' => 'AB 12 34']);
        $other = Equipment::create(['serial_number' => 'X-9']);
        $other->syncFields([['key' => 'رمز المصنع', 'value' => 'MK778']]);
        $found = fn (string $code) => $this->getJson('/api/lookup?code='.rawurlencode($code))->assertOk()->json();
        $is = function (string $how, array $ids, string $code) use ($found): void {
            $answer = $found($code);
            $this->assertSame([$how, $ids], [$answer['how'], array_column($answer['matches'], 'id')], $code);
        };

        $is('exact', [$part->id], '0056');
        $is('spaces', [$spaced->id], 'AB1234');
        $is('spaces', [$spaced->id], 'AB 1 2 34');
        $is('spaces', [$part->id], '00 56');
        $is('contains', [$spaced->id], 'B123');
        $is('parts', [$part->id], '142 0971 0056 2023');
        $is('parts', [$other->id], "REF:MK778;LOT\x1D2023");
        $is('inside', [$part->id], '142097100562023');
        $is('inside', [$part->id], '1420971005 62023');
        $this->assertNull($found('999 888 777')['how']);

        // The whole text wins over its groups
        $whole = Equipment::create(['serial_number' => '142 0971 0056 2023']);
        $is('exact', [$whole->id], '142 0971 0056 2023');
        $is('spaces', [$whole->id], '1420971 00562023');
    }

    public function test_a_group_found_in_many_fields_says_nothing_and_a_serial_number_comes_first(): void
    {
        for ($i = 0; $i < 6; $i++) {
            Equipment::create(['serial_number' => "Y-{$i}"])->syncFields([['key' => 'سنة الصنع', 'value' => '2023']]);
        }
        $this->getJson('/api/lookup?code='.rawurlencode('777 2023'))->assertJsonPath('matches', []);
        $unit = Equipment::create(['serial_number' => '777']);
        $this->getJson('/api/lookup?code='.rawurlencode('777 2023'))->assertJsonPath('how', 'parts')->assertJsonCount(1, 'matches')->assertJsonPath('matches.0.id', $unit->id);
    }
}
