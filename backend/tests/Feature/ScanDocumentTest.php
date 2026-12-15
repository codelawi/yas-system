<?php

namespace Tests\Feature;

use App\Models\ScanDocument;
use App\Models\ScanFolder;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class ScanDocumentTest extends TestCase
{
    use RefreshDatabase;

    private ScanFolder $folder;

    protected function setUp(): void
    {
        parent::setUp();
        $this->folder = ScanFolder::create(['name' => 'مجلد']);
    }

    /** Creates a document in the test folder through the API and returns its id. */
    private function newDocument(string $title = 'مسح'): int
    {
        return $this->postJson('/api/scan-documents', ['scan_folder_id' => $this->folder->id, 'title' => $title])->assertCreated()->json('id');
    }

    public function test_viewing_is_open_but_changes_need_a_pin(): void
    {
        $document = ScanDocument::create(['scan_folder_id' => $this->folder->id, 'title' => 'مستند', 'columns' => ScanDocument::defaultColumns()]);

        $this->getJson("/api/scan-folders/{$this->folder->id}")->assertOk()->assertJsonPath('documents.0.title', 'مستند');
        $this->getJson("/api/scan-documents/{$document->id}")->assertOk()
            ->assertJsonPath('document.title', 'مستند')->assertJsonPath('document.folder.name', 'مجلد');
        $this->postJson('/api/scan-documents', ['scan_folder_id' => $this->folder->id, 'title' => 'x'])->assertUnauthorized();
        $this->postJson("/api/scan-documents/{$document->id}/scan", ['code' => 'ABC'])->assertUnauthorized();
    }

    public function test_new_document_starts_with_the_default_columns_inside_its_folder(): void
    {
        Sanctum::actingAs(User::factory()->create());

        $this->postJson('/api/scan-documents', ['scan_folder_id' => $this->folder->id, 'title' => 'فحص المعدات'])
            ->assertCreated()
            ->assertJsonPath('columns.1.key', 'code')
            ->assertJsonPath('duplicate_scope', 'document')
            ->assertJsonPath('rows_count', 0);
        $this->postJson('/api/scan-documents', ['title' => 'بلا مجلد'])->assertUnprocessable()->assertJsonValidationErrors('scan_folder_id');
        $this->postJson('/api/scan-documents', ['scan_folder_id' => 999, 'title' => 'x'])->assertUnprocessable()->assertJsonValidationErrors('scan_folder_id');
    }

    public function test_scans_add_rows_and_a_repeated_code_is_not_added_again(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $id = $this->newDocument();

        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => ' 24A0539655744 '])
            ->assertOk()->assertJsonPath('status', 'added')->assertJsonPath('row.code', '24A0539655744')->assertJsonPath('row_number', 1);
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'http://repo.local/eq/S-1'])
            ->assertJsonPath('status', 'added')->assertJsonPath('row_number', 2);
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => '24A0539655744'])
            ->assertJsonPath('status', 'duplicate')->assertJsonPath('row_number', 1)->assertJsonPath('document.id', $id);

        $this->getJson("/api/scan-documents/{$id}")->assertJsonCount(2, 'rows')->assertJsonPath('rows.1.code', 'http://repo.local/eq/S-1');
    }

    public function test_rows_can_be_typed_edited_and_deleted(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $id = $this->newDocument();
        $first = $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'A-1'])->json('row.id');
        $typed = $this->postJson("/api/scan-documents/{$id}/rows")->assertCreated()->json('id');

        $this->putJson("/api/scan-documents/{$id}/rows/{$typed}", ['code' => 'A-1'])
            ->assertUnprocessable()->assertJsonPath('errors.code.0', 'scan_duplicate');
        $this->putJson("/api/scan-documents/{$id}/rows/{$typed}", ['code' => 'B-2', 'cells' => ['notes' => 'سليم', 'unknown' => 'x']])
            ->assertOk()->assertJsonPath('code', 'B-2')->assertJsonPath('cells.notes', 'سليم')->assertJsonMissingPath('cells.unknown');

        $this->deleteJson("/api/scan-documents/{$id}/rows/{$first}")->assertNoContent();
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'C-3'])->assertJsonPath('row_number', 2);
    }

    public function test_columns_can_be_added_renamed_and_removed_but_the_code_column_stays(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $id = $this->newDocument();
        $columns = [
            ['key' => 'no', 'label' => '#'],
            ['key' => 'code', 'label' => 'الرقم'],
            ['key' => 'c_place', 'label' => 'المكان'],
        ];

        $this->putJson("/api/scan-documents/{$id}", ['title' => 'مسح المستودع', 'columns' => $columns])
            ->assertOk()->assertJsonPath('document.title', 'مسح المستودع')->assertJsonPath('document.columns.2.label', 'المكان');
        $row = $this->postJson("/api/scan-documents/{$id}/rows")->json('id');
        $this->putJson("/api/scan-documents/{$id}/rows/{$row}", ['cells' => ['c_place' => 'A', 'notes' => 'gone']])
            ->assertJsonPath('cells.c_place', 'A')->assertJsonMissingPath('cells.notes');

        $this->putJson("/api/scan-documents/{$id}", ['columns' => [['key' => 'no', 'label' => 'ت']]])
            ->assertUnprocessable()->assertJsonPath('errors.columns.0', 'scan_doc_bad_columns');
        $this->putJson("/api/scan-documents/{$id}", ['columns' => [['key' => 'code', 'label' => 'x'], ['key' => 'evil', 'label' => 'y']]])
            ->assertUnprocessable();
    }

    public function test_deleting_a_document_deletes_its_rows(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $id = $this->newDocument();
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'A-1']);

        $this->deleteJson("/api/scan-documents/{$id}")->assertNoContent();
        $this->assertDatabaseCount('scan_document_rows', 0);
    }

    public function test_revision_changes_with_every_change_so_open_screens_can_refresh(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $id = $this->newDocument();
        $list = $this->getJson('/api/scan-folders/revision')->assertOk()->json('revision');
        $this->getJson("/api/scan-documents/{$id}/revision")->assertExactJson(['revision' => 0]);

        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'A-1']);
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'A-1']); // duplicate: nothing changes
        $row = $this->postJson("/api/scan-documents/{$id}/rows")->json('id');
        $this->putJson("/api/scan-documents/{$id}/rows/{$row}", ['cells' => ['notes' => 'x']]);
        $this->putJson("/api/scan-documents/{$id}", ['title' => 'جديد']);

        $this->getJson("/api/scan-documents/{$id}/revision")->assertExactJson(['revision' => 4]);
        $this->getJson("/api/scan-documents/{$id}")->assertJsonPath('document.revision', 4);
        $this->assertNotSame($list, $this->getJson('/api/scan-folders/revision')->json('revision'));
    }

    public function test_a_main_row_takes_accessory_rows_scanned_or_typed_under_it(): void
    {
        Sanctum::actingAs(User::factory()->create());
        $id = $this->newDocument();
        $main = $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'M-1'])->json('row.id');
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'M-2'])->assertJsonPath('row_number', 2);

        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'A-1', 'parent_id' => $main])
            ->assertJsonPath('status', 'added')->assertJsonPath('row.parent_id', $main)->assertJsonPath('row_number', '1-1');
        $typed = $this->postJson("/api/scan-documents/{$id}/rows", ['parent_id' => $main])->assertCreated()->assertJsonPath('parent_id', $main)->json('id');
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'M-3'])->assertJsonPath('row_number', 3);

        // An accessory's code cannot repeat either, and accessories have no accessories
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'M-2', 'parent_id' => $main])->assertJsonPath('status', 'duplicate')->assertJsonPath('row_number', 2);
        $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'X', 'parent_id' => $typed])->assertUnprocessable()->assertJsonPath('errors.parent_id.0', 'scan_parent_invalid');
        $other = $this->newDocument('آخر');
        $this->postJson("/api/scan-documents/{$other}/rows", ['parent_id' => $main])->assertUnprocessable()->assertJsonValidationErrors('parent_id');

        // Deleting the main row deletes its accessories
        $this->deleteJson("/api/scan-documents/{$id}/rows/{$main}")->assertNoContent();
        $this->assertSame(['M-2', 'M-3'], array_column($this->getJson("/api/scan-documents/{$id}")->json('rows'), 'code'));
    }

    public function test_changes_sends_only_the_new_and_edited_rows_and_every_id(): void
    {
        Sanctum::actingAs(User::factory()->create(['name' => 'سالم']));
        $id = $this->newDocument();
        $old = $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'OLD'])->json('row.id');
        $edited = $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'EDITED'])->json('row.id');
        $gone = $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'GONE'])->json('row.id');

        $this->travel(10)->minutes();
        $stamp = $this->getJson("/api/scan-documents/{$id}")->assertOk()->assertJsonCount(3, 'rows')->json('stamp');
        $this->putJson("/api/scan-documents/{$id}/rows/{$edited}", ['cells' => ['notes' => 'تالف']])->assertOk();
        $this->deleteJson("/api/scan-documents/{$id}/rows/{$gone}")->assertNoContent();
        $new = $this->postJson("/api/scan-documents/{$id}/scan", ['code' => 'NEW'])->json('row.id');

        $changes = $this->getJson("/api/scan-documents/{$id}/changes?since={$stamp}")->assertOk()
            ->assertJsonPath('rows.1.scanned_by.name', 'سالم')
            ->assertJsonPath('document.revision', $this->getJson("/api/scan-documents/{$id}/revision")->json('revision'));
        $this->assertSame([$edited, $new], array_column($changes->json('rows'), 'id'));
        $this->assertSame([[$old, null, null], [$edited, null, null], [$new, null, null]], $changes->json('all'));
        $this->getJson("/api/scan-documents/{$id}/changes")->assertUnprocessable();
    }

    public function test_the_launcher_learns_whose_device_it_is_and_nobody_else_does(): void
    {
        Sanctum::actingAs(User::factory()->create(['name' => 'سالم']));
        $this->getJson('/api/settings', ['X-Repo-Pool' => '1'])->assertOk()->assertHeader('X-Repo-User', rawurlencode('سالم'));
        $this->travel(2)->minutes();
        $this->getJson('/api/settings')->assertOk()->assertHeaderMissing('X-Repo-User');
    }

    public function test_every_documents_name_is_listed_with_its_folder_to_search(): void
    {
        ScanDocument::query()->delete();
        $folder = ScanFolder::create(['name' => 'مخزن A']);
        $old = ScanDocument::create(['scan_folder_id' => $folder->id, 'title' => 'كاميرا Canon 5D', 'columns' => ScanDocument::defaultColumns()]);
        $this->travel(1)->minutes();
        $new = ScanDocument::create(['scan_folder_id' => $folder->id, 'title' => 'جرد 2026-12-15', 'columns' => ScanDocument::defaultColumns()]);
        $new->rows()->create(['position' => 1, 'code' => 'X', 'cells' => []]);

        $this->getJson('/api/scan-documents')->assertOk()->assertJsonCount(2)
            ->assertJsonPath('0.id', $new->id)->assertJsonPath('0.rows_count', 1)->assertJsonPath('0.folder.name', 'مخزن A')
            ->assertJsonPath('1.title', $old->title);
    }
}
