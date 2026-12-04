<?php

namespace Tests\Feature;

use App\Models\User;
use App\Support\OfflinePin;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Tests\TestCase;

class LauncherPinTest extends TestCase
{
    use RefreshDatabase;

    /**
     * Runs repo:launcher-pin with the PIN on standard input, as the launcher does.
     *
     * @return array{0: int, 1: array<string, mixed>}
     */
    private function check(string $stdin): array
    {
        $stream = fopen('php://memory', 'r+');
        fwrite($stream, $stdin);
        rewind($stream);
        $input = new ArrayInput(['command' => 'repo:launcher-pin']);
        $input->setStream($stream);
        $output = new BufferedOutput;

        $code = $this->app->make(Kernel::class)->handle($input, $output);

        return [$code, json_decode(trim($output->fetch()), true)];
    }

    public function test_an_admin_pin_is_accepted_and_the_admin_hashes_come_back(): void
    {
        User::factory()->admin()->create(['name' => 'Moath', 'pin' => '4821']);
        User::factory()->create(['pin' => '7777', 'offline_pin' => OfflinePin::make('7777')]);

        [$code, $answer] = $this->check("4821\n");

        $this->assertSame(0, $code);
        $this->assertTrue($answer['ok']);
        $this->assertSame('Moath', $answer['name']);
        $this->assertCount(1, $answer['hashes']);
        $this->assertTrue(OfflinePin::matches('4821', $answer['hashes'][0]));
    }

    public function test_a_wrong_pin_is_refused(): void
    {
        User::factory()->admin()->create(['pin' => '4821']);

        [$code, $answer] = $this->check("1111\n");

        $this->assertSame(1, $code);
        $this->assertSame(['ok' => false, 'reason' => 'wrong_pin'], $answer);
    }

    public function test_a_pin_that_is_not_an_admin_is_refused(): void
    {
        User::factory()->create(['pin' => '5555']);

        [$code, $answer] = $this->check("5555\n");

        $this->assertSame(1, $code);
        $this->assertSame('not_admin', $answer['reason']);
    }

    public function test_an_inactive_admin_is_refused(): void
    {
        User::factory()->admin()->create(['pin' => '4821', 'is_active' => false]);

        [$code, $answer] = $this->check("4821\n");

        $this->assertSame(1, $code);
        $this->assertSame('wrong_pin', $answer['reason']);
    }

    public function test_an_empty_pin_is_refused(): void
    {
        [$code, $answer] = $this->check('');

        $this->assertSame(1, $code);
        $this->assertFalse($answer['ok']);
    }
}
