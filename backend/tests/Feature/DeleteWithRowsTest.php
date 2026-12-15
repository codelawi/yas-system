<?php

namespace Tests\Feature;

use App\Models\Equipment;
use App\Models\ScanDocument;
use App\Models\ScanDocumentRow;
use App\Models\ScanFolder;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class DeleteWithRowsTest extends TestCase
{
    use RefreshDatabase;

    private Equipment $unit;

    private ScanDocument $first;

    private ScanDocument $second;

    protected function setUp(): void
    {
        parent::setUp();
        $folder = ScanFolder::create(['name' => 'مجلد'])->id;
        $this->first = ScanDocument::create(['scan_folder_id' => $folder, 'title' => 'الأول', 'columns' => ScanDocument::defaultColumns()]);
        $this->second = ScanDocument::create(['scan_folder_id' => $folder, 'title' => 'الثاني', 'columns' => ScanDocument::defaultColumns()]);
        $this->unit = Equipment::create(['serial_number' => 'DR-1']);
        Sanctum::actingAs(User::factory()->create());
    }

    private function row(ScanDocument $document, ?string $code, array $more = []): ScanDocumentRow
    {
        return ScanDocumentRow::create($more + ['scan_document_id' => $document->id, 'position' => $document->rows()->count() + 1, 'code' => $code, 'cells' => []]);
    }

    public function test_its_rows_are_found_by_link_serial_number_and_label(): void
    {
        $main = $this->row($this->first, 'edited later', ['equipment_id' => $this->unit->id]);
        $this->row($this->first, 'ACC', ['parent_id' => $main->id]);
        $this->row($this->second, 'https://repo.local/eq/DR-1');
        $this->row($this->second, 'DR-10');
        $this->row($this->second, 'https://repo.local/eq/DR-10');
        $other = Equipment::create(['serial_number' => 'OTHER']);
        $this->row($this->second, 'DR-1', ['equipment_id' => $other->id]);

        $this->getJson('/api/equipment/document-rows?ids='.$this->unit->id)->assertOk()->assertExactJson([
            'rows' => 3,
            'documents' => [['id' => $this->first->id, 'title' => 'الأول', 'rows' => 2], ['id' => $this->second->id, 'title' => 'الثاني', 'rows' => 1]],
        ]);
        $this->getJson('/api/equipment/document-rows?ids=')->assertOk()->assertExactJson(['rows' => 0, 'documents' => []]);
    }

    public function test_rows_stay_unless_asked_for(): void
    {
        $this->row($this->first, 'DR-1');

        $this->deleteJson("/api/equipment/{$this->unit->id}")->assertNoContent();
        $this->assertSoftDeleted($this->unit);
        $this->assertSame(1, ScanDocumentRow::count());
    }

    public function test_rows_go_with_the_equipment_when_asked_for(): void
    {
        Storage::fake();
        Storage::put('scan_photos/a.jpg', 'x');
        $this->row($this->first, 'DR-1', ['photo_path' => 'scan_photos/a.jpg']);
        $this->row($this->first, 'DR-2');
        $revision = $this->first->fresh()->revision;

        $this->deleteJson("/api/equipment/{$this->unit->id}", ['with_rows' => true])->assertNoContent();
        $this->assertSoftDeleted($this->unit);
        $this->assertSame(['DR-2'], ScanDocumentRow::pluck('code')->all());
        $this->assertSame($revision + 1, $this->first->fresh()->revision);
        Storage::assertMissing('scan_photos/a.jpg');
    }

    public function test_several_at_once_with_accessories_and_a_repeated_accessory_number(): void
    {
        $second = Equipment::create(['serial_number' => 'DR-2']);
        Equipment::create(['parent_id' => $second->id, 'serial_number' => 'OWN']);
        Equipment::create(['parent_id' => $second->id, 'serial_number' => 'SHARED']);
        Equipment::create(['parent_id' => Equipment::create(['serial_number' => 'KEPT'])->id, 'serial_number' => 'SHARED']);
        foreach (['DR-1', 'DR-2', 'OWN', 'SHARED', 'KEPT'] as $code) {
            $this->row($this->first, $code);
        }

        $this->postJson('/api/equipment/bulk-delete', ['ids' => [$this->unit->id, $second->id], 'with_rows' => true])->assertOk()->assertJsonPath('deleted', 4);
        $this->assertSame(['SHARED', 'KEPT'], ScanDocumentRow::orderBy('id')->pluck('code')->all());
    }

    public function test_nothing_goes_when_the_large_delete_is_refused(): void
    {
        foreach (range(1, 6) as $i) {
            Equipment::create(['parent_id' => $this->unit->id, 'name' => "ملحق {$i}"]);
        }
        $this->row($this->first, 'DR-1');

        $this->deleteJson("/api/equipment/{$this->unit->id}", ['with_rows' => true])->assertUnprocessable();
        $this->assertNotSoftDeleted($this->unit);
        $this->assertSame(1, ScanDocumentRow::count());
    }

    public function test_deleting_a_row_never_deletes_the_equipment(): void
    {
        $row = $this->row($this->first, 'DR-1', ['equipment_id' => $this->unit->id]);

        $this->deleteJson("/api/scan-documents/{$this->first->id}/rows/{$row->id}")->assertNoContent();
        $this->assertNotSoftDeleted($this->unit);
    }
}
