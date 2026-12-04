<?php

namespace App\Console\Commands;

use App\Services\BackupManager;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;

#[Signature('repo:backups')]
#[Description('List the backups (JSON: the backup folder and its backups, newest first); used by the launcher')]
class BackupListCommand extends Command
{
    public function handle(BackupManager $backups): int
    {
        $this->line(json_encode([
            'folder' => $backups->folder(),
            'backups' => $backups->list(),
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));

        return self::SUCCESS;
    }
}
