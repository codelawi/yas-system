<?php

namespace App\Support;

/**
 * A scanned code or a text read by the camera, cut up for the lookup (LookupController). Printed
 * numbers are often groups on one line (142 0971 0056 2023), read with a space too many or too few,
 * while the system may know only one group. The phone does the same (codeParts, squeeze in
 * frontend/src/offlineData.js).
 */
class CodeText
{
    /** Shorter parts say nothing ("2 of 3"). */
    private const MIN_PART = 3;

    /** The text without any space. */
    public static function squeeze(string $text): string
    {
        return preg_replace('/\s+/u', '', $text);
    }

    /**
     * The groups of a text, the longest first: cut at spaces and at the marks makers put between
     * values, control characters included. Dashes, dots and slashes stay: they are inside numbers.
     * Empty when the text is one group.
     *
     * @return list<string>
     */
    public static function parts(string $text): array
    {
        $parts = preg_split('/[\s\x00-\x1F;,|:=()\[\]{}#]+/u', $text, -1, PREG_SPLIT_NO_EMPTY);
        $parts = array_values(array_unique(array_filter($parts, fn (string $p) => mb_strlen($p) >= self::MIN_PART && $p !== $text)));
        usort($parts, fn (string $a, string $b) => mb_strlen($b) <=> mb_strlen($a));

        return $parts;
    }
}
