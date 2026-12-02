<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('scan_document_rows', function (Blueprint $table) {
            // An accessory row belongs to a main row of the same document, shown under it; deleted with it
            $table->foreignId('parent_id')->nullable()->after('scan_document_id')->constrained('scan_document_rows')->cascadeOnDelete();
        });
    }

    public function down(): void
    {
        Schema::table('scan_document_rows', function (Blueprint $table) {
            $table->dropConstrainedForeignId('parent_id');
        });
    }
};
