<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use Symfony\Component\Console\Input\StreamableInputInterface;
use Throwable;

/**
 * Checks an admin PIN for the launcher (the desktop app that starts the system), which asks for
 * one before stopping the system or changing its settings. The PIN comes on standard input, so
 * it never shows in the list of running programs.
 *
 * Prints one line of JSON. On success it also lists the admins' PIN hashes (the same hashes
 * phones check offline), so the launcher can check a PIN while the database is down.
 * Exit code: 0 = an active admin's PIN, 1 = wrong PIN or not an admin, 2 = could not check.
 */
#[Signature('repo:launcher-pin')]
#[Description('Check an admin PIN given on standard input (used by the launcher)')]
class LauncherPinCommand extends Command
{
    public function handle(): int
    {
        $stream = $this->input instanceof StreamableInputInterface ? $this->input->getStream() : null;
        $pin = trim((string) fgets($stream ?? STDIN));
        if ($pin === '' || strlen($pin) > 20) {
            return $this->answer(['ok' => false, 'reason' => 'wrong_pin'], self::FAILURE);
        }

        try {
            $user = User::findByPin($pin);
            if (! $user || ! $user->is_active) {
                return $this->answer(['ok' => false, 'reason' => 'wrong_pin'], self::FAILURE);
            }
            if ($user->role !== 'admin') {
                return $this->answer(['ok' => false, 'reason' => 'not_admin'], self::FAILURE);
            }
            $user->rememberOfflinePin($pin);

            $hashes = User::query()
                ->where('role', 'admin')
                ->where('is_active', true)
                ->whereNotNull('offline_pin')
                ->pluck('offline_pin')
                ->values()
                ->all();

            return $this->answer(['ok' => true, 'name' => $user->name, 'hashes' => $hashes], self::SUCCESS);
        } catch (Throwable $e) {
            return $this->answer(['ok' => false, 'reason' => 'unavailable', 'error' => $e->getMessage()], 2);
        }
    }

    private function answer(array $data, int $code): int
    {
        $this->line(json_encode($data, JSON_UNESCAPED_UNICODE));

        return $code;
    }
}
