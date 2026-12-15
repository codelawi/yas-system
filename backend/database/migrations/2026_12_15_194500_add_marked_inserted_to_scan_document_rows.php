<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('scan_document_rows', function (Blueprint $table) {
            // Marked as inserted by hand, with no equipment found to link it to (equipment_id)
            $table->boolean('marked_inserted')->default(false)->after('equipment_id');
        });
    }

    public function down(): void
    {
        Schema::table('scan_document_rows', function (Blueprint $table) {
            $table->dropColumn('marked_inserted');
        });
    }
};
