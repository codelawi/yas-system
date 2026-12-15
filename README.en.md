# Equipment Repository System

[العربية](README.md) · Screenshots: [docs/screenshots](docs/screenshots)

Laravel 13 (API) + React (Vite, Ant Design) + MySQL. It runs fully offline on the local network.

- **Import from Word**: every table in a `.docx` file is read on its own.
  - A table with a header row (like the LUKAS file): each row is one equipment, keyed by the `الرقم التسلسلي` column.
  - A 2-column `Key | Value` table: one equipment.
  - Merged cells, empty rows, and header rows repeated on each page are handled.
  - A review step shows new / already-existing / missing-serial items. For existing items you choose overwrite or skip.
  - You can choose a group for the imported equipment (new and overwritten). **Import from Word** on a group page opens the import with that group chosen.
- **Export**: Excel (.xlsx, right-to-left, one column per field) of the equipment list (same search / filters) and of the history; PDF through print pages (equipment data sheet, equipment list) and the browser's "Save as PDF".
- **Bulk edit**: set / remove a field, or set the category or group, on selected equipment. **Field names** (Settings): merge / rename keys everywhere, including the label design.
- **Maintenance & dates** per equipment (repeating every N months); "Done" logs the work and moves the date forward. Due / overdue list on the home page.
- **Custody (عهدة)**: hand over (optionally with accessories) with a return date, take back; the **العهد** tab lists who holds what, with overdue returns highlighted. Holder names need a PIN.
- **Damage reports**: anyone who scans a label can report a problem with a photo, without a PIN; closing it needs a PIN. Photos are included in backups.
- **Stocktake (جرد)**: start one for all equipment or a filtered location; scan by USB reader / typing (Enter), or by label photo; live found / missing / wrong place / unknown; Excel export.
- **Home page**:
  - Quick actions (scan, import, add, print) and clickable stat tiles.
  - "Equipment by" chart for any field: click a bar to open the filtered list.
  - System health: QR address, labels printed, last backup.
  - "Needs attention": equipment whose data contains words set in Settings.
  - Recent equipment and imports, a QR that opens the system on a phone, and 30-day activity (PIN only).
- **Dashboard**: search any value, filter by category, add/edit/delete equipment with flexible fields.
- **Accessories**: an equipment can have accessories. Each accessory is a full equipment (its own fields and page) linked permanently to one main equipment. Its serial has no rules: it may repeat or be empty. A QR label needs a serial, and when a serial is shared, scanning or searching it opens the main equipment first. Only main equipment must have a unique serial. You can add them from the equipment page, or create them on import from the columns you choose. Deleting a main equipment also deletes its accessories.
- **Equipment photo**: one photo per equipment, shrunk on the device before upload. Everyone can see it; adding or removing it needs a PIN. Photos are included in backups.
- **Groups (مجموعات)**: a kind of equipment, e.g. «وحدة الفتح والقص», holding every unit of that kind. Each unit keeps its own serial and details.
  - Only main equipment is grouped, and it is in at most one group. Accessories stay under their main equipment.
  - **Auto-group** suggests groups from equipment sharing a name (spelling-insensitive) and applies them only after you confirm.
  - New or imported equipment joins the group with its name.
  - The equipment list has a grouped view (one row per group that opens to its units) and a flat view.
  - Deleting a group keeps its equipment, without a group.
- **Boxes (صناديق)**: a numbered box with a name, a weight and its own QR label (`/box/<number>`) that any phone can open. Viewing is open to everyone; changes need a PIN.
  - An equipment can be in several boxes, and a main equipment brings its accessories in and out with it.
  - Add a new equipment, choose existing ones, or add a whole group at once. Contents are listed by group, with **Take the group out**.
  - The box page shows the number and name, large weight and item-count tiles, and each item's photo, name and up to 3 details. All actions are in one **Actions** menu.
  - Deleting a box keeps its equipment. Adding to and taking out of a box is in the history log.
  - **Box sheet**: the box page as an A4 sheet, with the QR at the left corner beside the box name and the figures stacked. Print it, or download it as PDF or as an editable Word file.
- **QR labels**: each QR holds a link like `http://<PC-IP>/eq/<serial>`. Any phone camera opens it, with no app needed. You can print labels for many items at once, sized for a label printer.
- **QR codes page**:
  - The address printed in QR codes.
  - **Label designer**: a canvas where you drag and resize QR codes, fields (serial, name, ت, main serial, company, or any Word key with a prefix), fixed text and frames.
    - Each text element has its own font size, bold, alignment, shrink-to-fit and wrap; positions are in mm with a 0.5 mm snap; arrow keys nudge.
    - Preview with real equipment.
    - The design is saved and used exactly when printing (`label_template` setting).
  - Printing labels for selected items or for all search/filter results.
  - Settings now only holds the Word serial-column names.
- **Network page**:
  - Shows every address the server can be reached on, as links with a scannable QR, a reachability test, and *Use for QR*, which sets the address printed in labels.
  - Warns when the label address no longer matches the computer, e.g. after the IP changed.
  - Lists the devices that opened the system (device type, user, last seen). Admins can name or block devices.
- **A QR address that never changes after printing**:
  - The Network page has a printable **setup guide for IT**, filled in with this PC's name, IP, MAC and port: DHCP reservation, a DNS name (recommended, e.g. `http://repo`), the firewall command, and a phone test.
  - Every print job counts its labels per QR address. Once labels exist, changing the address shows how many labels would break and needs the new address typed to confirm.
  - **مسح ملصق (Scan label)**: a live camera on https, a photo on plain http. It reads QR and Data Matrix codes:
    - a system QR label opens its equipment or box page, even if the label holds an old address;
    - any other code, such as the maker's Data Matrix on the equipment, is looked up in serial numbers, every field, and box numbers and names (equipment, accessories and boxes). One match opens at once, several are listed. Exact matches first, then the same text without its spaces, then values that contain the code, then each part of it by itself: equipment `0056` is found from `142 0971 0056 2023`;
    - **The same camera everywhere** (scan label, documents, accessories, vouchers, returns, stocktakes): once a code is read, "Read" covers the picture while the system works, so the hand can rest; the camera stays on. Messages go away by themselves after a few seconds, and a code still in view is not read again. In vouchers, returns and stocktakes a code that only partly matches asks which equipment it is before anything is recorded;
    - **Look in** (above the camera and on the page): "Equipment" looks in equipment, accessories and boxes only; "Equipment & documents" adds the rows of scan documents (the scanned text and every column), listed after equipment and boxes. The phone keeps the last choice; also works offline;
    - a row found opens like an equipment page: the scanned text as the serial number, the columns as details, and the photo of the line read. The page names the document and folder, and "Open in the document" opens the document's table with the row highlighted;
  - **Finding a document**: a search on the Scan documents page looks in the names of every document and folder, and one inside each folder looks in its documents. Words can be in any order, Arabic or English. Also works offline. Names that mix Arabic and English show in the order they were typed, on every page and in the Word file.
  - **Accessories in scan documents**: the accessory button beside a main row scans accessories for it with the camera, or adds an empty accessory row. An accessory shows under its row, moved in and numbered 3-1, 3-2… in the table and the Word file, and is deleted with its row. Its code cannot repeat, as for any row. In Scan label they show like equipment accessories: listed on the main row's page, and "Accessory of" on their own page. Also works offline.
    - **Deleting equipment that has rows in scan documents** asks whether to delete it from equipment only, or from the documents too. A row belongs to equipment inserted from it, or whose serial number or label was scanned in it. Deleting a row in a document never deletes equipment. Also works offline.
  - **Insert as equipment**: a button on the document page puts its rows in the system as equipment: the scanned text is the serial number, the columns its fields, and accessory rows its accessories. A review comes first, as for a Word import (new, already exists: overwrite or skip, inserted before), with a group to choose, or a group named after the document (made if it does not exist). Overwriting puts the document's columns in place of the fields with the same names and keeps the other fields. Rows without a scanned text are not inserted. Inserted rows are marked in the document, with a link to their equipment, and the folder's list shows for each document: inserted, n of m inserted, or not inserted. Needs the connection.
  - **Rows whose equipment was deleted**: when equipment is deleted and its row stays in the document, the row says so and does not count as inserted. Insert as equipment lists these rows apart, with when each was inserted, when it was deleted and by whom, and for each (or all): skip, insert again, or delete the row from the document. A number scanned again after the deletion is a new row.
  - **Marking rows as inserted**: the Select button on the document page chooses rows, all rows, or only those not inserted, and marks them as inserted (for equipment added before documents kept track of it) or takes the mark off. No equipment is made: a row whose number is in the system is linked to its equipment, the others are only marked. Needs the server.
  - **Rows on a phone**: a card for each row (or the table). A card opens the row from the bottom of the screen: its fields and its accessories. An accessory is added with a name (typed, or used before) and a number typed or read by the camera, which stays open to add several numbers with the same name.
    - the code or serial number can also be typed.
  - **Copy text** (a bar under the camera, in Scan label, scan documents and stocktakes): for equipment with no code. Lines read are outlined, in green when the system has them. A tap freezes the picture; a tap on a line opens a confirmation where the text can be corrected, with the system's serial numbers the line holds offered as buttons, even when look-alike characters were mixed up (O/0, I/1) or the number is one part of a longer line. Labels such as S/N, P/N, MODEL and REF are dropped. Scan documents keep a photo of the line read with the row.
    - Reading runs on the phone (PaddleOCR models on ONNX Runtime): about 30 MB downloaded once on first use, and saved by "Work offline" so it also works with no connection.
- **On phones**, dropdown lists, date pickers and delete confirmations open from the bottom of the screen at full width, everywhere in the system. On a computer they stay as they were.
- **Work offline (phones)**: on the **Work offline** page a phone downloads all equipment, accessories, boxes, maintenance dates and problem reports, with photos if you tick it. Later, with no connection to the system, scanning a label with the phone camera still opens the equipment or box page, with a yellow **Offline** bar and the date of the data. The **Scan label** page looks Data Matrix codes up in the data saved on the phone. **Work from the phone's copy** is a switch on that page: while it is on the phone never contacts the system, even after it is restarted; **Go back online** turns it off and offers to sync. If the connection is lost without it, the phone waits about two seconds once, then works from its copy and looks for the system in the background. The copy updates by itself about every 10 minutes while connected and unlocked with a PIN. **How many?** shows the total, handed out and not handed out of any equipment (and, with a PIN, who has them), with or without a connection.
  - View only: changes and problem reports need the connection. History and custody holders are never stored on the phone.
  - Phones allow this only on **https**: run `start/windows/https-setup.ps1` on Windows or `start/macOS/START.command` on a Mac, and install its certificate once on each phone (the page shows how). The QR address becomes `https://repo.local`, and only labels printed with it open without a connection.
  - Download again before each trip. On iPhone, Safari may clear the data if the system is not opened for about a week.
- **PIN per person**: viewing is open to everyone. Any change asks for the person's PIN, and the history log records who changed what.
- Arabic (RTL) and English interface.

## Folders

```
backend/    Laravel API + serves the built dashboard (backend/public/app)
frontend/   React source (only needed to change the UI)
start/       scripts that start the system: start/windows (Windows PC), start/macOS (Mac)
```

## Install on the Windows laptop (XAMPP, phone hotspots)

Follow **`start/windows/START-HERE.txt`** (in Arabic) step by step: install, network, phone test, https, backups, printing.

- **XAMPP**: MySQL comes from XAMPP; the system lives in `C:\repo` and runs on PHP 8.3+ from `C:\php` through `start-server.bat`. After `https-setup.ps1`, XAMPP's Apache sits in front of it for http and https.
- **Laragon**: an alternative, in the appendix at the end of the guide.

The QR codes contain the laptop's name, **`https://repo.local`** (mDNS). It works on any phone hotspot even when the IP changes. Plan B, if a phone can't open `.local`: the laptop is the hotspot, with the fixed address `192.168.137.1`.

| File in `start/windows/` | What it does |
|---|---|
| `START-HERE.txt` | The setup-day guide |
| `setup.bat` | Installs the system: database, tables (only adds, never re-creates), first admin, first backup. The launcher's first-time setup does the same |
| `start-server.bat` | Runs the system on PHP (keep its window open): on port 80, or on `127.0.0.1:8000` behind Apache once `https-setup.ps1` set up XAMPP |
| `hotspot-setup.ps1` | PowerShell (admin): renames the laptop to `repo`, turns on mDNS, firewall on every network, no sleep, sets the QR address |
| `https-setup.ps1` | PowerShell (admin): the system's certificate for https, port 443, QR address `https://repo.local`. Needed for phones to open labels without a connection. With **XAMPP** it puts XAMPP's Apache in front of the system (http 80 + https 443) and `start-server.bat` then runs it on `127.0.0.1:8000`; with **Laragon** it checks Laragon's Apache |
| `apache-proxy.conf` | The Apache settings `https-setup.ps1` puts in XAMPP (not copied by hand) |
| `apache-vhost.conf` | Laragon only: copy to `C:\laragon\etc\apache2\sites-enabled\00-repo.conf` (its https part starts after `https-setup.ps1`) |
| `backup.bat` / `schedule-backup.bat` | Backup now / daily backup at 14:00 |
| `update.bat` | After copying a new version: backup first, then database changes. The launcher's Maintenance tab updates the system instead |
| `find-php.bat` | Finds PHP 8.3+ in PATH or `C:\php` (used by the other scripts) |

### Data safety
- **Backups**: database, original Word files, equipment and damage-report photos, and custody form templates in one zip. Made automatically once a day while the system is used, by the scheduled task, before every update, with **Settings → Backups → Back up now**, and from the launcher's Maintenance tab. The oldest are removed beyond the "keep" limit (default 30).
- **Backup folder**: set it in Settings to another disk, a USB stick or a network share.
- **Restore**: from the launcher's Maintenance tab, or `php artisan repo:restore`. The current data is backed up first, so a restore never loses anything.
- With `APP_ENV=production`, Laravel refuses `migrate:fresh`, `migrate:refresh`, `migrate:reset` and `db:wipe`.
- Deleted equipment is soft-deleted, and every change is in the history log.

## Run on a Mac (https, phone hotspots)

Double-click the files in `start/macOS/` in Finder. They need PHP 8.3+ (`brew install php`) and MySQL from XAMPP, Homebrew or DBngin. The web server is the Apache built into macOS, so XAMPP's own Apache is not used (`START.command` stops it if it holds ports 80/443).

| File in `start/macOS/` | What it does |
|---|---|
| `START.command` | Starts everything. Keep its Terminal window open; closing it stops the system. MySQL, the https certificate, Apache on http 80 + https 443 in front of the system, database changes, then the system on `127.0.0.1:8000`. The first time, it creates `backend/.env` |
| `network-setup.command` | Once, with `START.command` running: names the Mac `repo` on the network (Bonjour), so phones open **`https://repo.local`** on any hotspot whatever the IP. Also allows Apache through the macOS firewall and sets that address as the QR address |
| `common.sh` | Used by the two files above (finds PHP and Apache) |

The certificate is in `backend/storage/https`, as on Windows. Copy that folder between the PC and the Mac and the phones need nothing new.

## The launcher (the system's start panel)

A one-window program that starts and stops the system, in place of `START.bat` and `START.command`. Put it in the system folder (next to `START.bat`) and it finds the system by itself.

- **Windows**: `Equipment Repository.exe` is built on GitHub (**Actions** → **Launcher (Windows)** → **Artifacts**), and attached to every version on the **Releases** page. Nothing to install.
- **Mac**: built on the Mac itself: `cd launcher && npm install && npm run dist:mac` puts `Equipment Repository.app` in the system folder.

What it does:

- **Status**: Start and Stop, the state of each part (MySQL, Apache, the system, the print station), the start steps one by one, and the phone addresses. A part that stops by itself is started again up to 3 times in 10 minutes, then it warns.
- **The system's network**: next to Start, a list of the networks the computer is connected to; one is picked before starting (no PIN), and the best one is suggested the first time. Only devices on it (and this computer) reach the system: Apache refuses devices on other networks. To change it, stop the system first. If the picked network is not connected at Start (or at boot), the launcher waits a minute for it, then stops and asks for another. On Windows the computer's own hotspot is listed even while off; picking it opens it with the system and closes it when the system stops. **Open the system** opens `https://repo.local`, or, if that does not work on this computer, its address on the picked network — never `localhost`.
- **Servers**: the launcher runs several servers of the system at once, so nobody waits for somebody else's work. It starts with two, keeps at least one more than the active devices (up to 12), and stops the ones not needed. The tab shows each server and the device it serves, the connected devices, and the average wait. Started from `START.bat` or `start-server.bat`, the system still has one server.
- **Logs**: the launcher's messages, the system's log (Laravel), Apache and MySQL in one place, with search and an errors-only filter. Known errors are explained with what to do. Logs older than 30 days are deleted by themselves.
- **The network while running**: a new address of the picked network is followed (a new https certificate when needed, and Apache lets in the network's devices at its new address).
- **The name repo.local**: announced by the launcher itself while the system runs, so the computer does not need to be renamed (nor Windows restarted). It stops with the system.
- **A hotspot from this computer (Windows only)**: on/off, its name and password, and a QR code phones scan to join it. To run the system on it, pick it in the network list next to Start. The computer's address on it is always `192.168.137.1`.
- **QR codes on screen**: to open the system on a phone, and to install the certificate on a phone (once).
- **This computer while the system runs**: it does not sleep, its screen stays on, and closing the lid does not put it to sleep (a Mac asks for its password once only); all of it goes back as it was when the system stops. The Device card warns of what could stop the system: running on battery or a low battery, little free disk space, Windows waiting for a restart to finish updates, a wrong clock.
- **Firewall**: asked once, at the first start by hand. On Windows Apache's ports are opened for Apache only, so nothing is open while the system is stopped.
- **First-time setup**: with no `backend/.env`, the Status tab shows a First-time setup card in place of `setup.bat`: the database details with a server connection test, then **Set up and start** creates the settings file, the database and its tables, the first admin (PIN `1234`) and the first backup, and starts the system.
- **Maintenance → System updates**:
  - The launcher looks for a new version on the GitHub **Releases** page by itself, a minute after it opens and then every 6 hours, and shows "A new version is available" on the Status and Maintenance tabs.
  - It is installed only with the launcher's PIN: the install button, then the PIN.
  - The install: download and checksum, stop the system, a backup, swap the program files, database changes, start the system. `backend/.env` and `backend/storage` (data, photos, backups) are kept as they are.
  - If any step fails, the files and the database go back to how they were before the update, and the system starts on the previous version. If the power goes off during an update, the launcher finishes going back the next time it opens.
  - On Windows the launcher itself is replaced too; the new one is used the next time it opens.
  - The repository is private, so the launcher needs a read-only **GitHub token** (see "Publishing a new version" below). It is stored encrypted on this computer, and saving it needs the launcher's PIN.
  - A git copy (a development copy, like the Mac's) is not updated by the launcher: use `git pull`.
- **Maintenance → Backups**: the backups with their date and size, their folder with a button to open it, Back up now, and restore from the list or from a file (the launcher's PIN). The current data is backed up before a restore.
- **Print station**: the printer issue vouchers print on by themselves (or the computer's default printer), and a Print a test page button (A5).
- **Settings**: start with the computer, the launcher's PIN, the print station and its printer, the language, the computer while the system runs, the database (from `backend/.env`, with a connection test), the PHP and XAMPP paths, the ports.
- **The launcher's PIN**: needed to stop the system, quit the launcher and save the settings. It is the launcher's own, not one of the system's users' PINs. It is made the first time the launcher opens (4 to 8 digits, typed twice) and changed on the Settings tab with the current one. Before it exists Start works, while Stop and the settings ask to make it first. Five wrong tries lock it for a minute.
- **A forgotten PIN**: delete `backend/storage/app/launcher/pin.json`, then open the launcher: it asks for a new one. (Anyone who can reach the computer's files can do this.)
- Closing the window does not stop the system: the launcher stays next to the clock.

Its settings are in `backend/storage/app/launcher/settings.json`, its log in `backend/storage/logs/launcher`.

### Publishing a new version

On the development machine, once the changes are merged into `main`:

```bash
git tag v1.4.0
git push origin v1.4.0
```

GitHub (**Actions** → **Release**) builds the full system package with its PHP libraries (so the laptop needs neither Composer nor internet besides the download) and the Windows launcher, and puts both on the **Releases** page. The launcher on the laptop then shows "A new version is available" by itself.

- A tag with a dash (such as `v1.4.0-rc.1`) is a test release; the launcher does not offer it.
- **The GitHub token** (once per computer): in GitHub open **Settings → Developer settings → Fine-grained tokens → Generate new token**, choose only this repository, and give **Contents: Read-only**. Paste it in the launcher's Maintenance tab.
- **A new install from a release** (after XAMPP and PHP, as in the guide): download `equipment-repository-v….zip` and `Equipment Repository.exe` from the release page. Unzip, move the contents of the folder inside to `C:\repo`, put the launcher in it and open it: it shows the first-time setup.

## Printing labels
Use the **QR codes** page (or select items in **Equipment** → **Print labels**). Each label prints as one page sized like your label (set on the QR codes page). In the browser print dialog choose the label printer, set margins to *None* and scale to 100%. If the printer driver has its own paper size setting, set it to the same label size.

Box labels print from the **Boxes** page or a box's **Actions** menu: only the QR code, as large as the label allows, one label per page. Their label size is chosen on the print page and remembered on that computer.

## Development (on the Mac)

```bash
# backend: MySQL from XAMPP (start MySQL in XAMPP first), database `equipment_repo`
cd backend && php artisan migrate --seed && php artisan serve      # http://127.0.0.1:8000
# start over with an empty database (deletes all data!)
php artisan migrate:fresh --seed

# frontend with hot reload (proxies /api to :8000)
cd frontend && npm install && npm run dev                          # http://localhost:5173

# build the dashboard into backend/public/app (do this before copying to the PC)
cd frontend && npm run build
```

`composer.json` pins the PHP platform to 8.3, so `vendor/` also works on the Windows PC's PHP.

## Word import rules
- After uploading, click **فتح الملف وتخصيصه (Open & customize file)**. It opens the file's tables on one full page, as they look in Word, with a toolbar above them. Changes apply to this import only; the Word file does not change.
  - **Edit**: type in any cell, insert or delete rows and columns, paste a block from Excel, and undo with Ctrl+Z. **New table** adds a table of your own.
  - **Select with the mouse**: drag, or use Shift and Ctrl; a row number or column head selects the whole line. Then choose a type for the selection: serial, ت, field, accessory or ignore. Selecting a header cell or every item in a column sets the column; fewer cells set those cells only.
  - **Link to a cell**: select a cell, press **Link to a cell**, then click the cell to take the value from. The value follows later edits to that cell. On a cell in an item's row, it sets that item's field. On a header or title cell, the cell's text is the field name and every item in the table gets it.
  - **Group**: each table can use the group from the review page, no group, an existing group or a new one. Rows can have their own choice from the toolbar. "No group" also stops the item joining a group with its name; an item being overwritten keeps its current group.
  - For each table choose the layout: *rows*, *Key | Value* or *ignore*. The star button makes the selected row the header row.
  - Opening the file and applying again clears the changes made in the review list for that file.
- The serial column is found by name. The names are set in **Settings** → *Serial number column names* (default includes `الرقم التسلسلي` and its `ى` spelling, `Serial Number`, `SN`, `S/N`).
- In a header-row table, the other columns become fields of that equipment. For LUKAS this means the serials of the parts (مضخة يدوية, تمساح…). Empty cells are skipped.
- **Row number «ت»**: the table's row-number column (default names: `ت`, `م`, `تسلسل`, `#`, `No`; edit them in **Settings**) is saved as the equipment's **ت**, not as a normal field. Arabic digits (١٢٣) are understood. ت restarts in every table and stays empty when a table has no ت column. It shows as a sortable column in the equipment list and on the QR label (it can be hidden on the QR page).
- **Accessory columns**: in the review step, choose the columns that hold accessories (e.g. `مضخة يدوية`, `تمساح`, `خراطيم`). Each value becomes an accessory named after its column and linked to that row's equipment. A cell with several lines creates several accessories.
  - A number of up to 3 digits is how many there are. It is saved in the accessory's `عدد` field, and its serial is made from the equipment's: serial `5501` gives `5501ACC01`, `5501ACC02`… in the order of the accessories in that row. Arabic text after the number (`1حقيبة كتان`) goes in a `ملاحظات` field.
  - Any other value is the accessory's own serial. A count of 0, or a cell with no letter or digit such as `-`, creates no accessory.
  - Importing the same row again updates these accessories, including ones saved earlier with the count as their serial. The choice is remembered for the next import. The same serial may repeat on other equipment; importing the same accessory again under the same equipment adds nothing.
- A vertically merged cell (e.g. one `المكان` for several rows) gives its value to each row.
- If a table has no serial column, its rows show as *No serial number*. You can type the serials in the review step.
- Only `.docx` is supported. Save old `.doc` files as `.docx` first.
