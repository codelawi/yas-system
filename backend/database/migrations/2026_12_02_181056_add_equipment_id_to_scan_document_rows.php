<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('scan_document_rows', function (Blueprint $table) {
            // The equipment the row was put in the system as («إدراج كمعدات»): the row is marked as inserted
            $table->foreignId('equipment_id')->nullable()->after('parent_id')->constrained('equipment')->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::table('scan_document_rows', function (Blueprint $table) {
            $table->dropConstrainedForeignId('equipment_id');
        });
    }
};
