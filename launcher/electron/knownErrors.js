// Errors we know, recognised in the logs. The screen shows each one in plain words with what to
// do about it (src/i18n.js, keys known_<id>_title / known_<id>_fix).
export const KNOWN_ERRORS = [
  { id: 'vendor_missing', test: /vendor[\\/]autoload\.php/i },
  { id: 'db_refused', test: /SQLSTATE\[HY000\] \[2002\]|Connection refused.*3306|Can't connect to (local )?MySQL server/i },
  { id: 'db_access', test: /SQLSTATE\[HY000\] \[1045\]|Access denied for user/i },
  { id: 'db_unknown', test: /SQLSTATE\[HY000\] \[1049\]|Unknown database/i },
  { id: 'db_outdated', test: /SQLSTATE\[42S22\]|SQLSTATE\[42S02\]|Unknown column|Base table or view not found/i },
  { id: 'db_gone', test: /MySQL server has gone away|Lost connection to MySQL server/i },
  { id: 'db_crashed', test: /InnoDB: .*(corrupt|Database page corruption)|Table '.*' is marked as crashed/i },
  { id: 'port_busy', test: /AH00072|could not bind to address|Address already in use|Only one usage of each socket address|Failed to listen on/i },
  { id: 'cert_mismatch', test: /AH02565|AH02238|key values mismatch|certificate and private key .* do not match/i },
  { id: 'cert_file', test: /AH02579|AH02580|Init: Unable to read (server )?certificate|SSLCertificateFile: file .* does not exist/i },
  { id: 'app_key', test: /No application encryption key has been specified|MissingAppKeyException/i },
  { id: 'memory', test: /Allowed memory size of \d+ bytes exhausted/i },
  { id: 'disk_full', test: /No space left on device|There is not enough space on the disk/i },
  { id: 'storage_perm', test: /(The stream or file|failed to open stream).*(Permission denied|could not be opened)|storage.* Permission denied/i },
  { id: 'upload_size', test: /POST Content-Length of \d+ bytes exceeds the limit|PostTooLargeException/i },
  { id: 'php_ext', test: /could not find driver|Call to undefined function (mb_|zip_)|Class "ZipArchive" not found/i },
  { id: 'proxy_down', test: /AH01114|AH00957|AH01102|proxy: HTTP: attempt to connect to 127\.0\.0\.1/i },
  { id: 'timeout', test: /Maximum execution time of \d+ seconds exceeded/i },
]

/** The id of the known error in this text, or null. */
export function knownError(text) {
  for (const k of KNOWN_ERRORS) if (k.test.test(text)) return k.id
  return null
}
