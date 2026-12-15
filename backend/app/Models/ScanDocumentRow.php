<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\Relation;
use Illuminate\Support\Facades\Storage;

class ScanDocumentRow extends Model
{
    /** Where photos of lines read by the camera's text mode are kept (included in backups). */
    public const PHOTO_FOLDER = 'scan_photos';

    protected $fillable = ['scan_document_id', 'parent_id', 'equipment_id', 'marked_inserted', 'position', 'code', 'cells', 'photo_path', 'scanned_at', 'scanned_by'];

    protected $casts = ['cells' => 'array', 'marked_inserted' => 'boolean', 'scanned_at' => 'datetime'];

    protected $hidden = ['photo_path'];

    protected $appends = ['photo_url'];

    public function document(): BelongsTo
    {
        return $this->belongsTo(ScanDocument::class, 'scan_document_id');
    }

    /**
     * Rows put in the system as equipment, or marked so by hand.
     *
     * @param  Builder<ScanDocumentRow>  $query
     */
    public function scopeInserted(Builder $query): void
    {
        $query->where(fn (Builder $q) => $q->whereNotNull('equipment_id')->orWhere('marked_inserted', true));
    }

    /** The main row an accessory row belongs to (null for a main row). */
    public function parent(): BelongsTo
    {
        return $this->belongsTo(self::class, 'parent_id');
    }

    /** A main row's accessory rows, in the order they were added. */
    public function children(): HasMany
    {
        return $this->hasMany(self::class, 'parent_id')->orderBy('position')->orderBy('id');
    }

    /**
     * The row's number (ت) as the table shows it: main rows are counted 1, 2, 3… and an accessory
     * row takes its main row's number and its own place under it (3-1, 3-2…).
     */
    public function number(): int|string
    {
        $before = fn (Builder $query, self $row) => $query->where(fn ($q) => $q->where('position', '<', $row->position)
            ->orWhere(fn ($q) => $q->where('position', $row->position)->where('id', '<=', $row->id)));
        $main = $this->parent_id ? $this->parent : $this;
        $mainNo = $before(self::query()->where('scan_document_id', $main->scan_document_id)->whereNull('parent_id'), $main)->count();
        if (! $this->parent_id) {
            return $mainNo;
        }

        return $mainNo.'-'.$before(self::query()->where('parent_id', $this->parent_id), $this)->count();
    }

    public function scannedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'scanned_by');
    }

    /** The photo of the line read (text mode), or null. The URL changes with the photo, so it can be cached. */
    public function getPhotoUrlAttribute(): ?string
    {
        return $this->photo_path
            ? '/api/scan-documents/'.$this->scan_document_id.'/rows/'.$this->id.'/photo?v='.substr(md5($this->photo_path), 0, 8)
            : null;
    }

    /**
     * Deletes the photo files of these rows (before the rows go: the database removes a document's
     * or folder's rows by itself, without deleting files).
     *
     * @param  Builder<ScanDocumentRow>|Relation<ScanDocumentRow, *, *>  $rows
     */
    public static function deletePhotoFiles(Builder|Relation $rows): void
    {
        $paths = $rows->whereNotNull('photo_path')->pluck('photo_path')->all();
        if ($paths) {
            Storage::delete($paths);
        }
    }
}
