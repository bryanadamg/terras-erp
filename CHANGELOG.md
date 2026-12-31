# Changelog

All notable changes to this project are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`).

Version bumps are derived from [Conventional Commits](https://www.conventionalcommits.org/)
on `main`:
- `fix:` → PATCH
- `feat:` → MINOR
- `feat!:` / `fix!:` / a `BREAKING CHANGE:` footer → MAJOR
- `chore:` / `refactor:` / `style:` / `perf:` / `docs:` / `test:` → no bump (unless the diff it
  describes is user-facing, in which case use `feat`/`fix` instead)

## [Unreleased]

## [1.37.0] - 2026-12-31

### Added
- Dashboard flow cards show in red how many orders are late: past their planned date and not started
- Clicking the count on a dashboard flow card opens the Work Queue on exactly the orders it counted, at that station
- Dashboard flow lines show how many open orders take each route, and routes with none are paled out
- Clicking a dashboard flow line lists the BOMs behind that route, and each one opens in Bill of Materials

### Fixed
- Two stations that feed each other are joined by a clean return arrow on the dashboard flow instead of giant loops
- An empty or short list is white down to the bottom of its window instead of leaving a beige area under it

## [1.36.0] - 2026-12-30

### Added
- The Kartu Celup prints the colour's L*a*b* values beside the colour code, taken from the Color Library, also on layouts that were already customised
- Stock On-Hand flags items whose total stock is below their reorder point, on screen and in the Excel export
- An expanded BOM shows its sample photo at the top of BOM Details, with the design file beside it

### Changed
- An expanded item on Item Inventory shows its settings, its stock lot by lot, the open orders for it and the BOMs that make or use it, instead of only the event log, which is now folded at the bottom

## [1.35.0] - 2026-12-29

### Added
- The bottom of the menu shows which version of the app is running

### Changed
- A location, work center or dye recipe that orders, items or lab dips still use can no longer be deleted, and the message lists what uses it; before, it was removed from those records without a word
- A lot that still has stock can no longer be deleted

### Fixed
- An action refused for a missing permission names that permission as the Roles page does and says where an admin can add it
- An item, customer or supplier that cannot be deleted says which records still use it
- A duplicate, a text that is too long or a record that no longer exists is named instead of showing "Internal server error"
- A form the server refuses stays open with what was typed and says why: work centers, operations, items, sample requests, lab dips and work orders
- A refused logo, company profile, weighing tolerance or location quarantine change no longer reads as saved
- A failed backup download says so instead of saving the error as the backup file, and a failed snapshot or upload gives its reason
- The BOM designer says when a photo or design file was not saved, for example an iPhone .heic photo
- The weaving monitor and setting orders say why a change or start was refused instead of doing nothing
- A sales order, purchase order, manufacturing order or item refused for another reason no longer claims its code already exists, and a code already taken suggests the next number
- Refused nested manufacturing orders, voided or moved stock, color and combo removals, reservations, delivery notes and Excel exports give the reason
- A wide sample photo no longer squashes the panels beside it in the BOM designer, and existing items are no longer marked NEW

## [1.34.0] - 2026-12-29

### Added
- Saving a changed component BOM that other products use names those products and asks whether to save it as new for this product only or change it for all of them
- An item with more than one BOM shows which one orders use (Default) and which they do not (Alternate), and another can be set as the default

### Changed
- Saving a BOM writes only the levels that changed, and the confirmation marks the others as No change
- The finished item of an existing BOM can no longer be changed, and its code changes only when it is typed
- The packing scanner keeps the camera on after a wrong code

### Fixed
- The BOM designer shows the component recipe that orders really use, marks a saved recipe as a recipe instead of a draft, and lets it be edited there
- A new BOM code and removing every component are saved instead of being dropped without a message
- Removing a size that a production run was planned with is refused, naming the size and the run, instead of reading as saved
- Three equal components at 33.33% can be saved, and a component's routing step no longer offers "Any step", which was never saved
- A BOM that cannot be opened shows an error instead of an empty new BOM
- The audit log shows the old and new recipe of a BOM edit instead of the old one on both sides
- Logging a work order without a location offers only the lots the picked machine can use, and none before a machine is picked
- A log refused for missing stock names the material, the location that is short and where the stock is
- Dates before 07:00 no longer fall on the day before on new sales orders, purchase orders, receipts, lab dips and samples, their filters and reports, the dashboard, and weaving days and output
- A list no longer gets stuck reloading itself while the page is opening

## [1.33.0] - 2026-12-28

### Added
- Quarantine Packing offers a Reject status, which keeps the lot on hold like every status but OK
- Recording a shade in Dyeing Orders warns when the bath is still open on the Dyeing Monitor

### Changed
- Recording a shade needs only the Record Shade permission and no longer stops the bath, which stays open until it is stopped on the Dyeing Monitor or its work order is finished
- The sign-in screen asks for username and password together, with a show-password button and the user's photo and name above the form, over a tilted city map that gives way to a simpler one on a slow machine

### Fixed
- Logging production with two or more lots of a substitute material no longer draws the replaced material from stock as well

## [1.32.0] - 2026-12-26

### Added
- Each purchase order item takes its own notes, shown on the order and when receiving, printed under the item, and carried in the purchase report on screen, in print and in the Excel export
- Deleting a BOM first shows the orders using it and the sub-BOMs that go with it, and offers to archive it instead: an archived BOM leaves new orders, existing orders keep it, and it can be restored
- An old attribute can be archived, so it is no longer offered on new entries while existing records keep showing it, and restored at any time
- A dyed order without a colour can be given one

### Changed
- Picking a colour variant lists only the colour codes linked to it, on sales orders, production runs, manufacturing orders and new lots
- The colour ordered on a printed article reaches the manufacturing order of the base dyed for it, and changing the printed order's colour by hand moves the base with it

### Fixed
- Setting up a bath in Dyeing Orders no longer starts it on the Dyeing Monitor, so its colour can be matched and its rate set before it is started, and Dyeing Orders no longer asks for a shade result until then
- A printed article's base counts in its own colour on the production run materials, Booking Stock, the Work Queue and work order materials, so a base being made no longer reads as short
- Deleting something still in use says what uses it instead of failing silently
- Deleting a BOM keeps the sub-BOMs that orders were already made from
- Deleting an attribute or value that BOMs, stock or recipes use is refused instead of quietly removing it from them
- Deleting a colour code used on orders or stock archives it instead of blanking it there

## [1.31.0] - 2026-12-24

### Added
- Logging production of a kg item can take its quantity from a USB weigh scale: connect it on the log form (desktop or scanner, in Chrome or Edge), watch the live weight, and Use weight once it has settled; typing the quantity still works
- The Dyeing Monitor, Dyeing Orders and Setting Orders show each work order's staging box beside its status, and both order lists refresh when lots are staged
- Data Import takes a Combos sheet, adding each new combo to the Combo library and the Combo attribute, and refuses a colour or combo whose code or name is too long

### Changed
- A work order's staging shows as one coloured box beside its status (blue staged, amber partly staged, grey not yet issued), with the state explained on hover
- Date filters share one From/To control across lists and reports, and stack on a phone
- Screens show placeholders while loading instead of zeros or empty messages

### Fixed
- Restoring a snapshot is all-or-nothing and takes a safety snapshot first, so a failed or mistaken restore no longer loses data or uploaded files
- A work order's staging chip no longer slides under the row's action buttons
- Section pages (Sales, Procurement, Inventory, Production) load their own figures when opened directly instead of showing 0, and Sales and Procurement count every order rather than one page
- The Sales and Procurement section pages list recent orders by order number and customer or supplier instead of a raw ID
- The production log shows the item's unit beside the quantity on Work Orders and the scanner

## [1.30.0] - 2026-12-19

### Added
- A sales order line woven to greige but not yet dyed can change its colour and colour code, carried onto its orders, while its quantity stays fixed
- The Sales Orders Excel export gives a line shipped more than once one row per shipment, with its shipment number, ship date and only what that shipment carried
- Pick Lists and Dispatch show each document's date and filter by a From/To date range in your own days
- Data Import's Colours sheet creates a colour variant missing under Item Attributes instead of refusing the shade

### Changed
- An expanded BOM shows a skeleton tree in its structure pane while the full tree loads

## [1.29.2] - 2026-12-18

### Added
- The Stock Ledger shows a carton's move in its alt unit too (pieces, gross), on screen, in print and in the Excel export

### Fixed
- A sales order's "from stock" chip shows its unit and alt count again when a production run held stock for a sized line
- A stock adjustment or new stock entry with a long note saves, and the note shows in the Stock Ledger's Notes column instead of crowding the reference
- A QC reject's reason and a dispose's reason are written on the Stock Ledger rows they post, for lots, production logs and cartons alike
- Booking Stock shows each row's colour, finds it by colour code and carries it in the Excel export, so two shades of one item can be told apart
- The Manufacturing Orders Excel export carries each order's combo and attributes, and the same size and colour the list shows
- Data Import links combo finished goods to the Combo attribute like the item form, so their BOMs and orders can take a combo
- The Weaving Monitor's empty message names knitting machines too, since they now show there

## [1.29.1] - 2026-12-18

### Changed
- Work Orders, the Work Queue and Lots share one row of work center type tabs, built from Routing in production order and named as Routing names them, so Covering, Knitting and any type added later get their own tab instead of falling under Others
- The Work Queue's header is two tidy rows, search and view tools on top, the Material button and filters below; its status pills are grouped and colour-dotted by readiness, and its counts moved to coloured pills in the footer
- The Work Queue's "no planned date" banner is now a No date pill that lists just those orders, so they can be given dates
- The Work Queue's Material on hand opens in its own window, explains each column in English and Indonesian, and shows zero as "—"

### Fixed
- Knitting machines such as crochet show on the Weaving Monitor again, and their logs make greige lots and draw from mounted warp beams like weaving looms
- The Colours list search finds a colour by its source item or lab dip code
- A sales order's Production Lineage shows each order's colour, combo and size, so sibling orders of one run no longer look identical

## [1.29.0] - 2026-12-18

### Added
- Stock On-Hand, Lots and Quarantine Packing search every typed word across item, size, colour and combo, so "<item> L ORANGE" narrows to that item in size L and Orange; a word that is a size name matches that size only, so L no longer pulls in XL
- Stock On-Hand's footer totals the rows found per unit (kg, pcs, yard) and per carton alt unit (Pcs, Gross), not only kg
- The work center Type list offers Knitting in place of the unused Warping, plus Covering; work centers typed Warping become Knitting
- Quarantine Packing's order row shows when its oldest held lot entered quarantine and how many days ago, without opening the row, and the Excel export carries both
- Every level of a BOM tree, not only the root, takes its own Product Sample Photo

### Fixed
- Editing a BOM shows its saved sample photo and design file instead of "No file chosen", so they no longer look unsaved
- Editing a sample request uploads a newly picked sample photo or design file instead of silently dropping it, and shows the ones already saved
- The unused Warping standard operation is no longer a locked system row, so it can be deleted, and the general Kartu Kerja layout is named for Knitting and Covering

## [1.28.0] - 2026-12-18

### Added
- Data Import gives a template workbook to fill, with a Guide sheet and header notes saying what each column takes and which are required
- Data Import shows the workbook as a spreadsheet with sheet tabs, each refused row tinted with its reason, and a card per sheet counting its new, existing and problem rows
- Data Import's check and import show a live progress bar with the sheet and row count being read

### Changed
- Data Import is laid out as four steps, each holding its own buttons, takes a dropped workbook, and its spreadsheet fills the page and scrolls inside itself so the sheet tabs stay on screen

## [1.27.0] - 2026-12-18

### Added
- The Weaving Monitor asks for a note when a run is paused, shows it on the paused badge in the monitor and on the loom card, and carries it in the Excel export
- A wrong packing log can be voided while the order is open, putting its drawn stock, scrap and packaging back and removing its cartons, under a new Void Log permission
- Packing orders have their own Close Order permission on the Roles page, granted to every role that could already edit them
- Data Import takes a Colours sheet, with a Color variant column linking each shade to its Colors variant value, and its finished goods sheet takes Weight/unit and Weight unit columns
- New Stock Entry and the Lots page's New Lot take a supplier lot number, stamped on the lot they create
- A lot's Change Size reason is kept on the lot and printed under its size on the carton label and the lot label, including carton labels customised before the field existed
- The Lots list shows a lot's remaining qty in its alt unit too (a carton's pieces), on screen and in the Excel export
- Quarantine Packing shows the date each lot entered quarantine and how many days it has been there
- The Stock On Hand Excel export gains a Size column and a Summary sheet totalling each item by size and colour

### Changed
- A staged or partly staged work order shows a labelled Staged / Partial chip beside its status instead of a faint box icon

### Fixed
- Surat Jalan date, vehicle, driver, carrier and notes can still be filled in after the shipment is verified or dispatched; only its pick lists stay frozen
- Per-packer production output credits the operator typed on the pack screen when someone else logged it, instead of the logged-in account, and the pack form suggests operator names
- Renaming a zone or bin renames its code too, and a renamed zone's bins take its new code prefix

## [1.26.0] - 2026-12-13

### Added
- Material Usage filters by location, showing what is stocked there and what left it in the month, such as the raw material store's outflow for planning purchases
- Sample request and lab dip lists search by customer name

### Changed
- Phone screens take the terras-ui phone look: one blue header band per screen (the scan terminals put their own title and back arrow in it), white list cards with tappable rows, stat tiles for key figures, and finger-sized buttons and fields that no longer make iOS zoom in
- Toasts are white cards with a coloured stripe that can be swiped away, and filter counts read "Pending 32" instead of "Pending (32)"

### Fixed
- Material Usage by location counts every way stock leaves it, including QC rejects, beam mounts, disposals, packing and picking, and a month that only sees an earlier month's draw returned reads 0 instead of negative
- On phones, a selected filter chip, primary buttons and coloured panel headers show their colour instead of white text on nothing

## [1.25.1] - 2026-12-11

### Fixed
- The dashboard flow canvas, Weaving Monitor machine grid, dispatch list, purchase report, and customer and supplier lists sit on the light window body below their rows instead of a beige frame
- Section home pages open in the standard window on the light body instead of a beige block
- Signed-out screens fill the whole page with the login blue, so there's no white flash on the redirect to login and no grey bar under the backdrop

## [1.25.0] - 2026-12-10

### Added
- A Material Usage report lists each item's stock, open purchase orders, what ongoing manufacturing orders still need and this month's production usage, grouped by category
- Production Output can be searched by item code or name, narrowing its rows and totals to that item
- Phones stay signed in for up to 30 days without use (90 days at most) instead of being logged out every 24 hours
- New permissions, each granted to every role that could already do the action: Allocate from stock on sales orders, Print Surat Jalan and Cancel on shipments, Stock On Hand's Excel export, and Print Kartu Packing, Print Carton Labels and Print Kartu Picking

### Fixed
- Audit Logs open for a role given Audit Log view instead of only admins, record history panes open for any user, and every entry names who made it
- Packing orders, the Weaving Monitor, manufacturing orders, lot label reprints and sales order lines load their lots, beams, stock, orders and lab-dip shades for a role holding only that page's permission
- A pick list opened by a role without sales order view lists its cartons to pick instead of an empty table
- Searching a lot split off a produced lot finds its work order and manufacturing order, like the lot it came from
- A logged-out visit goes straight to the login page instead of flashing the app first

## [1.24.0] - 2026-12-09

### Added
- The dashboard opens on a flow canvas of every station, linked by the routes the BOMs follow, with sales orders and dispatch along the top. Each card shows its machines and work queue counts and opens that station's monitor or work queue; hovering a card lights up its links
- Hide list-table columns from a Columns button or by right-clicking a column header, like Excel. The choice is remembered per user, and a bar on the header marks hidden columns with a Show option beside it
- The Lots list shows each lot's item name next to its item code
- The Dyeing Monitor's Set Rate has its own permission, so a role given monitor rights sees it without Set Up Baths

### Changed
- Feedback Board columns use tinted red, amber, gray, blue and green cards instead of solid title bars

### Removed
- The desktop dashboard's Overview and Floor tabs, replaced by the flow canvas

### Fixed
- A QC reject on a piece split off a produced lot counts in Production Output and comes off the order's progress
- Hidden columns stay hidden when switching between English and Indonesian, and showing or hiding a column no longer squeezes a re-shown column to zero width
- The Weaving Monitor's target, lines and rate edits need their own Set Rate permission, and Override shows only to users who can save it
- Recording a dye shade needs the Record Shade permission, not just the monitor's Stop
- The sidebar and boot screen use the current theme colours instead of the old XP blue

## [1.23.0] - 2026-12-09

### Added
- Scanning a pick list can move each carton to a chosen location, such as the loading deck
- Void the newest production log straight from a work order's expanded completion log, not only from the Log dialog

### Changed
- The Surat Jalan no. is typed fresh on every print and never stored, and the Dispatch list drops its Reference column
- The Log dialog opens wider, and its previous entries list one item used per line, show more rows and hide the Void button on a log already voided

### Fixed
- A work order cut larger than its manufacturing order on purpose keeps running to the work order qty, instead of the manufacturing order delivering at its own qty or a measurement tolerance stopping the loom early
- Quarantine Packing shows a lot's new status at once, without a refresh
- A role with only Dye Order or Setting Order view sees its Dyeing or Setting Orders list instead of an empty one
- The Booking Stock table fills the page so its pager sits at the bottom

## [1.22.0] - 2026-12-07

### Added
- Split a lot by its alt-unit count (Gross, Yd, Pcs). The split dialog takes the count and fills in the weight in proportion, for the operator to correct to the scale reading. Stock still moves by the weighed kg, and the new lot keeps the count as typed
- The Feedback Board has a New Feedback button, and shows how many sent reports are still waiting to be reviewed
- A Done card on the Feedback Board keeps a chip saying whether it was urgent, a weekend fix, a later one or a feature

### Changed
- The Feedback Board draws its columns at once while it loads, so New Feedback can be used before the reports arrive

### Fixed
- The Feedback Board shows every open report however long ago it was last touched, not only the 100 most recently updated
- Feedback screenshots are stored in a new place each month, so reports with screenshots keep getting through as they pile up

## [1.21.0] - 2026-12-07

### Added
- Void a wrongly entered production log from its history, with a reason. Its stock movements are reversed, progress and statuses fall back, and the log stays marked VOIDED in grey on the log form, the phone and the work order list. Only a work order's newest log can be voided, and only while its output lot is untouched
- The Work Queue shows the gating material's free pool under Have when the pool holds more than the order claims
- A lot's Quarantine Packing note (e.g. "muda") shows on its lot chips everywhere, including New Packing Order's Held Lots and the phone packing screen, and prints on the Kartu Packing

### Fixed
- Closing a sales order cancels its unshipped pick lists, so their cartons show up again in Allocate from stock. Pick lists already stranded on closed orders are cancelled on upgrade
- The Pack dialog and the phone packing screen list only the lots the packing order holds, until those are packed out
- New Packing Order's Held Lots lists only lots in the order's colour, combo and size, and a packing order can no longer hold a lot of another colour
- The phone packing screen offers only lots at the order's pack-from location and leaves out lots still held in quarantine
- Printed work order cards leave a voided log's material out of the actual-used column
- The production log history keeps Pkg, Time and the row buttons on one line

## [1.20.0] - 2026-12-04

### Added
- A Feedback Board page, open to every user, shows what happened to each reported issue, including its priority and whether an approved feature has been scheduled
- A Data Import tab under Settings checks the legacy migration workbook and imports the reviewed suppliers, raw items and opening stock from it
- Legacy master data and opening stock can be loaded from the old ERP. Opening stock comes in as LEGACY_OPENING lots, and a re-run posts only the difference. WIP greige keeps its Terras name and size (e.g. 1298/12 PS Greige)
- Setting a lot to OK on Quarantine Packing asks for an optional note, which shows in a new Note column

### Changed
- The Dyeing Monitor measures a stopped batch's expected time against its run time, so a batch that overran shows under 100%

### Fixed
- The dashboard tabs and the Feedback Board sit in the same outer window frame as every other page

## [1.19.1] - 2026-12-04

### Fixed
- Item lists scoped to a category (the dye recipe chemical picker, purchase order lines, a role's category scope) always include its newest subcategories

## [1.19.0] - 2026-12-04

### Added
- The Kartu Packing lists the lots the order will pack, the same ones the pack form preselects
- The Kartu Celup's LOT line lists every lot staged to the bath, grouped per work order
- The beaming Kartu Kerja material list prints each yarn's warp ends, as the SPK does

### Changed
- Manufacturing order, production run and sales order pages load only the BOMs and stock balances on screen instead of the whole tables, and the item index is kept in the browser instead of re-downloaded on every page load

### Fixed
- A sales order line or packing order in an alt unit (e.g. yard) counts its packed cartons, so the progress bar, Excel export, READY and Delivered no longer read 0 packed
- The sales order Excel export states made, packed and shipped in the line's alt unit, with a column naming the unit
- The SPK material list prints each yarn's warp ends as whole numbers, including on a combination beam order, instead of a dash or 8.00
- Print sections and columns added after a layout was customised now appear in saved layouts
- Pickers and lookups no longer stop silently at a fixed cap: colour and chemical pickers search the server, work centres load whole, lot pickers keep older lots that still have stock, and the phone scanner fetches just the scanned order
- A lot, category or station-type action blocked by the role's scope names what is blocked and where an admin adds it, instead of a bare out-of-scope error

## [1.18.0] - 2026-12-02

### Added
- Cancel a production run or manufacturing order from the screen, taking its child orders and open work orders with it
- Cancel a sales order with a reason even after its production run and manufacturing orders exist
- Cancel a purchase order the supplier called off, or reopen a cancelled or short-closed one; a purchase order with goods receipts can no longer be deleted
- Cancel a packing order, or reopen a closed or cancelled one, from its row menu
- Filter the manufacturing order list by status and by with or without a sales order; filter packing orders and pick lists by status
- Lots and packing order cartons whose label has been printed are marked, from every screen that prints a lot or carton label
- Dyeing Orders, Setting Orders, the Dyeing Monitor and Lot Management have their own permissions (setup, shade, start, complete, stop, change size, print label), granted to everyone who could do it before
- Lot Management can be limited by the role's item categories as well as its locations
- Work Queue tabs, lot type tabs and the work order group picker follow production flow: Beaming, Weaving, Dyeing, Setting, Packing, General

### Changed
- The frontend runs on Next.js 16 and React 19

### Fixed
- Create, edit, delete, stage, carton scan, packing and close buttons show only to users the server will let do it, each following its own permission
- Rejecting lots, transferring lots, importing items, loom prep steps and printing a single work order's Kartu Kerja or labels respect the role's category, location and work center scope
- The production run quantity formula is editable by whoever the server lets save it, not only full admins
- Staging a lot that already sits on the work order's line counts as staged, never draws on other lots, and a lot returned from the line no longer reads as reserved in the store
- A reject into the bin the lot already sits in keeps the stock
- A weaving order whose beams are warped but not yet mounted reads Ready to mount in the Work Queue instead of Short
- Disposing a lot asks once more before writing it off, and cancelling a shipment names it in a danger confirm
- Reprinting a verified or dispatched delivery note no longer tries to save its details and shows an error
- Work order, sales order, lab dip and source sample links open the linked record, clearing leftover filters and jumping to the page that holds it
- A sales order search typed while the list is loading is no longer overwritten by the slower unfiltered load
- The sales order colour code search list shows in full instead of hiding behind the No Color Swatch row
- Purchase order Excel export finds the same orders as the list search, including by Surat Jalan no. and vendor lot
- Manufacturing order detail buttons (reopen, cancel) use the same raised button style as start and print

## [1.17.0] - 2026-12-01

### Added
- Every delete asks a second time before it goes through, and the second button is held briefly so a double-click can't pass both; work order, work center, operation, BOM Automator profile and partner deletes now use the same dialog
- The manufacturing order list shows the colour code beside the variant chips
- The Kartu Celup fills its Nomor PO and Customer from the sales orders behind the bath, falling back to the production run's sales order when the root order has none

### Fixed
- Moving a work order to another machine renames it after the new machine (a typed name is kept), and renaming a machine renames the work orders still named after it, so the Work Queue stops showing the old loom
- A scanned carton goes on the sales order line of its own colour, and is refused on a line of another colour
- Voiding a goods receipt or reversing a transfer whose stock was already used is refused instead of taking the used part from another lot, and a double-click can't post it twice
- Posting stock from an item's stock tab checks the role's category scope, as the stock screen does
- Clearing a BOM's machine, customer or spec, or a dye recipe's liquor ratio or colour, saves as cleared
- Sales order search finds a scanned shipment, pick list or Surat Jalan number; packing search finds the customer colour code; lab dip search finds the internal article code
- Editing a shipment's load or printed details clears its Surat Jalan printed mark, so the loading deck flags a reprint
- Taking the warp off a loom drops its abandoned draw-in or tuning, so the next warp doesn't open on the old tuner
- The work order export lists only the step's own materials, and the Unprinted filter counts setting lots
- A scanned SPK Produksi QR opens its manufacturing order; the phone manufacturing order search finds child orders and work order cards, opens from a ?mo= link, and isn't overwritten by a slower load
- A manufacturing order is flagged overdue only while open and from the day after its target end, as the work order list does
- A multi-lot log asks for more lots instead of quietly drawing only the ticked ones, and lists lots at the work center's input location
- Packing fills the alt count from the kg target when started from Quarantine Pack, keeps the item named after picking a sales order line, and a phone PCK scan finds older orders
- A live refresh no longer clears a tuner name half-typed on the weaving monitor
- Location and category exports contain only the rows the search shows
- The Kartu Kerja and Complete Run sheet show a per-100kg dye dose as % and grams, like the Kartu Celup
- Purchase report amounts and the purchase order list total are all before VAT, so VAT-inclusive and plain orders add up like with like
- A transfer's note prints on the stock ledger as it shows on screen and in Excel

## [1.16.0] - 2026-11-30

### Added
- BOM search finds every BOM that uses a component at any depth, so searching a raw material lists the finished goods made from it
- Colour codes can be categorised as Celup Elastic or Celup Benang, with a category column, filter and Excel export column in the colour library; existing colours start uncategorised

### Fixed
- The SPK Produksi QR code has a QR size setting and a drag handle in the print designer
- Returning a staged lot from Stage Materials sends it back to the store it was staged from; before, a step whose default source was its own input location left the lot staged while reporting it returned
- The dye recipe print shows per-100kg dye rates as % and their totals in grams with two decimals

## [1.15.0] - 2026-11-27

### Added
- Tree pickers have a search box, so a location can be found without scrolling; the beam and leftover-beam location pickers now use it instead of a long dropdown
- The weaving monitor's start-run picker shows each work order's size, and its manufacturing order fallback picker shows combo and size, so two orders for the same item can be told apart

### Fixed
- The SPK Produksi code prints as a QR code, so long manufacturing order codes scan
- The weaving monitor's lines, rate and efficiency editors accept typed input, and the rate takes two decimals
- The sample and lab dip report date filters keep focus while typing
- Sales order and purchase order quantities, VAT and discount accept decimals without the browser blocking save

## [1.14.1] - 2026-11-27

### Fixed
- The tablet scanner's work order log records everything the desktop log does, including cones and boxes
- Scanning a child manufacturing order's code opens that child inside its root row and highlights it
- The SPK Produksi barcode gets its own full-width row so a long manufacturing order code stays scannable

## [1.14.0] - 2026-11-26

### Added
- The production work order sheet prints each beam's warp ends in its material list
- A shipment records when its Surat Jalan is printed, and the loading deck flags shipments whose Surat Jalan hasn't been printed yet
- The manufacturing order tree shows whether the SPK Produksi was printed on every order in it, not just the root

### Fixed
- The tablet scanner lists only the machines in the work order's work center, and opens the new lot's label right after a log
- Every list toolbar follows the theme with the same layout: the row count, a labelled Refresh button after it, and a labelled Excel export button on the right. This brings the work order, dyeing and setting order toolbars and the purchase report's window into line
- Every page's create button reads "New <thing>" instead of "Create" or "Add"

## [1.13.0] - 2026-11-25

### Added
- The work order list flags open work orders past their target end date in red
- The work order Excel export includes each order's BOM material

### Fixed
- Scanning a work order card's barcode finds its row in every list search, including the manufacturing order it belongs to
- Pressing Enter in a list search box selects its text, so the next barcode scan replaces the last one instead of appending to it
- A work order log can draw one material from several lots, so warping can consume a covering order's per-box lots
- A new BOM's title strip points to the Finished Item picker instead of reading "Select an item"

## [1.12.0] - 2026-11-25

### Added
- Sales orders can be searched by the code or name of an item on their lines
- The New Production Run recipe picker shows each BOM's full code on its own line under the item name

### Fixed
- List screens find a row by every code it shows, so a scanned SPK barcode, a Work Queue link or a deep link always lands on its row. This covers manufacturing orders, work orders, production runs, the work queue, the dyeing monitor, sales orders, pick lists, shipments, packing orders, quarantine, purchase orders, the stock ledger, on-hand, booking stock, lots, BOMs and samples, matching child MOs, work orders, output lots, sales orders, cartons, receipts, colours and component items
- Searching manufacturing orders by a child MO's code shows the root MO it sits under
- The To Pick board and loading deck search every code and name on a row
- A scanned or pasted code with a stray leading or trailing space still finds its row
- The BOM Designer's header card no longer collapses, so the Finished Item picker shows when creating a BOM
- The BOM Automator's saved profiles, level and tip cards no longer collapse when the levels outgrow the dialog

## [1.11.1] - 2026-11-24

### Changed
- The tuner is picked from a dropdown beside the Tuning button, on the loom card and in the machine window, instead of a popup. It lists operator accounts and accepts a typed name for someone without one

## [1.11.0] - 2026-11-24

### Added
- Most list screens can be exported to Excel, each under its own Export Excel permission: work orders (every step matching the screen's filters), items, lots, BOMs, manufacturing orders, production runs, sample requests, customers, suppliers, packing orders, pick lists, shipments, lab dips, quarantine, colours, combos, attributes, categories, units, locations, packaging types, work centers, operations, the work queue and the audit log
- Drawing-in / tying-in can be exported one row per beam mount, with its beam type and loom
- When a loom enters Tuning, the app asks who is tuning. Production Output reports each tuning's tuner, start time and run start, with Excel export
- Access control is split into Users and Roles tabs, each with a list and a detail pane. Users with no role, with direct grants, or with grants their role already covers are flagged
- Roles can be duplicated, users can be assigned from a role, and a new role can be created from a user's grants

### Changed
- The lab dip and sample reports export to Excel instead of CSV, under their export permissions
- General and My Account settings are merged into one tab with You and Company sections. The profile card has an avatar picker, a collapsible password change, and display settings that apply instantly
- Weighing tolerance moves to Production Rules, and the Company section shows a live preview of the document header
- Database settings are split into sections: an overview, grouped live-event counters and a separate danger zone. Backups show their schedule as one sentence and snapshots as a timeline with the next run on top
- Access control and database settings show their list and detail in one panel instead of separate boxes
- The print layout designer uses the theme's warm neutrals instead of XP beige and grey

### Fixed
- Access control search boxes no longer stretch, the empty "Other" coverage pill is hidden, and the assign-user picker has a maximum width

## [1.10.0] - 2026-11-23

### Added
- Booking Stock counts open purchase order lines as incoming stock and lists them under each row
- A lot's size can be changed from the Lot screen without changing its item or stock
- Lab dip requests can be searched by colour, item and variant code, not just the request header
- The lab dip request list shows each request's variants in the Items column, side by side with their full codes, and puts only the ones that don't fit into "+n more"

### Changed
- The lab dip and sample request detail panel is rebuilt on tinted cards, showing status in the Identity card and each field's label beside its value
- The BOM expanded row is rebuilt as full-height tinted cards with a themed component table and the totals bar pinned at the bottom
- The BOM designer, BOM automator and BOM save confirmation are restyled with tinted section cards, theme chips and a themed structure tree
- Most create and edit dialogs are restyled with tinted cards, theme chips and theme colours, replacing the old beige boxes. This covers Create Item, sales order, New Manufacturing Order, New Production Run, Plan Work Orders, New Packing Order, bulk dyeing, dye recipe, stage and scan-bag, and the operator log and work order completion dialogs. Manual/Scan and pack-basis choices are now toggle chips

### Fixed
- Receive Goods offers Cones and Drum inputs again for purchase order items that aren't on the loaded items page
- Confirm dialogs show their red title bar and danger button again instead of rendering blank
- Long sample colour names wrap instead of overlapping, and the detail cards no longer clip or stretch
- Tinted cards no longer show a white frame inside their corners, and the BOM designer fills its dialog with its footer spanning the full width

## [1.9.1] - 2026-11-20

### Changed
- List tables take their header and grid lines from the shared terras-ui styles, and the column a list is sorted by is now underlined

## [1.9.0] - 2026-11-20

### Added
- Purchase Report (under Procurement): every goods receipt or every purchase order line, filtered by supplier, warehouse, category and a from–to date, with the price per item, Excel export and print — e.g. everything received into the Raw Material store this month
- The Purchase Orders list can be exported to Excel and printed, covering every order that matches the current search and status
- A purchase order can take prices that already include VAT: the pre-VAT price and the VAT are worked out from the gross, so the total stays exactly quantity × quoted price
- Receive Goods lets each line go to its own warehouse
- A wrongly entered goods receipt can be voided from the order's receipt history: its stock comes back out and the delivery can be received again correctly
- Stock transfers take a note, shown on the Stock Ledger and found by its search
- A wrong transfer can be reversed from the Stock Ledger, sending the stock back so it can be moved again correctly
- Booking Stock can be filtered by item category and exported to Excel
- Sales Orders can be exported to Excel, one row per order line
- New permissions for these exports: purchase order, booking stock and sales order Export Excel

### Changed
- A role's category access is set per top-level category and covers everything under it. It now also limits what the role sees in Items, Stock On-Hand, Stock Ledger and Booking Stock, not only what it can change
- The unit price of a line already on a purchase order can be edited, and the VAT checkbox now reads "Apply"
- Dialogs take the refreshed look: a light body, a framed window, a ghost close box and blue section bands. Create/edit purchase order, Receive Goods, new manufacturing order and new production run use the standard blue title band
- The header's scan, feedback and language controls are lighter outline buttons on the title band
- The page behind an open dialog no longer dims its sidebar and header

### Fixed
- Purchase orders show the item code on their order lines and receipt history
- The sales order form shows each line's size again when creating or editing an order
- Editing an item can clear its variant type and other fields back to none

## [1.8.0] - 2026-11-19

### Changed
- A lighter sidebar: a near-white menu with flat blue section bands, a softer hover, and a blue bar marking the current page. Title bars, the header and primary buttons use the same refreshed blue
- Striped lists use a softer stripe

### Fixed
- Pick Cartons no longer comes up empty for a sales order whose BOM has several sizes

## [1.7.0] - 2026-11-19

### Changed
- The collapsible sidebar opens and closes more smoothly: it eases open as the cursor approaches and lets go slowly when it moves away
- Pages no longer repeat their name in a title bar under the header, leaving more room for the list. Record counts and bulk actions (Items, Work Orders, Stock on Hand and others) now sit in the toolbar

### Fixed
- The page area has an even margin on all four sides and fills down to the bottom of the window
- The Purchase Orders table now takes its height from the page like the other lists, so it no longer cuts off short or overflows

## [1.6.0] - 2026-11-18

### Added
- The sidebar can collapse to a slim rail that opens as the cursor heads toward it, with the page resizing alongside. It starts pinned open; a pin icon switches to the hover rail, and the choice is remembered per browser

### Changed
- A refreshed look: a flat cobalt title band with a dot-matrix header, and codes, counts and number columns in JetBrains Mono. Printed documents are unchanged
- Quick Scan stays pinned above the sidebar menu instead of scrolling away with it

### Fixed
- An order covered by "Allocate from stock" now shows under To Pick → Ready to pick. Its allocated cartons were being counted toward older orders for the same item, leaving it at 0 cartons ready

## [1.5.1] - 2026-11-18

### Fixed
- Packing a lot from Quarantine Packing now fills in the finished good on the new packing order, even when the item isn't on the item picker's first page
- On a new packing order, picking an alt unit that has a single conversion (e.g. 1 Gross = 144 yard) applies it straight away, and the alt count is filled in from the kg target instead of staying at 0
- The dashboard floor plan sizes correctly under the UI zoom

## [1.5.0] - 2026-11-13

### Added
- Stock Ledger exports to Excel: every movement matching the current filters (not just the page), with times in your display timezone. Needs the new stock_ledger.export permission
- Dyeing Monitor has a from–to date filter (a batch is dated by its Complete, else Start, else set-up time) and an Excel export of every matching batch, under the new dyeing_monitor.export permission
- Weaving Monitor exports to Excel, one row per loom run with efficiency, kg, due date and projected completion, following the group / running-only filter, under the new weaving_monitor.export permission
- The SPK Produksi can print its Production Run number ("No. Production Run" in Print Layouts)
- SPK Produksi, Material Pull Sheet and SPK Sample can print a scannable barcode of their own number, so scanning it into the Manufacturing Orders, Production Runs or Samples search finds the document. SPK Sample shows it by default; a layout already customised in Print Layouts needs the field added there
- The Kartu Picking prints each carton's location and sorts the checklist by it, so pickers find boxes faster
- The dashboard has a live floor plan tab showing running machines and store stock

### Changed
- Production Output's Per Work Order view filters by status (All, In progress or Completed) instead of a Completed-only tick box
- Stage on Deck no longer opens the Surat Jalan print, since another department prints it
- The role editor shows scopes next to their permissions as grouped tables, and the default avatar section folds away
- The purchase order barcode is a real Code 128 that scans, instead of decorative bars
- Stock, manufacturing and dyeing pages stay fast as lots and recipes grow: the plant-wide stock feed is slimmer and the dye recipe pickers search on the server

### Fixed
- Scanning a work card's QR into the Work Orders search opens that work order
- The Surat Jalan printed a combo twice when it had no colour of its own

## [1.4.0] - 2026-11-12

### Added
- Packing orders, pick lists and shipments have their own grantable permissions instead of riding on the old sales-manage permission
- Company profile and the qty formula can be managed by anyone holding the System Admin edit permission, which used to be a toggle that did nothing
- Categories and Units tabs open on their own view permissions (category.view, uom.view) instead of attribute.view; Dyeing Orders / Setting Orders and the loom monitor's Calendar / Beams tabs likewise open on dye_order.view, setting_order.view, calendar.view and beam.view

### Changed
- Buttons and menu actions only appear for users holding the matching permission: lot create / split / reject / dispose / delete, attribute and unit create / edit / delete, Receive Goods on purchase orders, Close / Reopen on manufacturing orders, the sales order's Create Production Run shortcut, the Colors create-recipe shortcut, print buttons (card and label printing now separate), and lab dip / sample request status changes
- The loom monitor's single "manage" permission is split into start, stop, run-edit, calendar and unmount
- Reading packing orders, cartons and pick lists requires a warehouse permission
- The unused Reports View toggle is retired
- Pages load faster: each table shows as soon as its own data arrives, the server runs 4 workers so parallel requests no longer queue, and pages stop re-sending their requests after the first load

### Fixed
- Sidebar links sometimes needed a second click, because rows were rebuilt on every data refresh
- The sidebar Dashboard link went through an extra redirect
- Dashboard KPI refreshes reached only some users; they now reach everyone
- Phones stalled when first connecting to the server before falling back to HTTP/2

## [1.3.1] - 2026-11-12

### Changed
- Scanning a work card (Kartu Kerja) on a PC opens the work order's log form, the same one as on the Work Orders page, instead of a Start / Complete / Cancel screen; saving opens the new bag's label for printing, and closing it returns to the scanner ready for the next card. A pending work order starts on its first log; closing or cancelling a work order is done from the Work Orders page
- The phone scanner loads faster after a work card scan, since it no longer fetches every BOM and the full stock table it never used

## [1.3.0] - 2026-11-11

### Added
- Stock On Hand shows each row's qty in yards when it converts: greige through the item's g/y (or the packing order's sampled g/y), packed cartons through their counted length (e.g. 12 Pcs × 5 Yd = 60 Yd)
- The Stock On Hand Excel export adds Yards, Alt Qty, Alt UOM and Per Alt Unit columns, with total yards in the footer
- The Production Output report's Per Packer view shows output in yards (column, per-day average, summary tile, and the by-day / by-item / packing-order breakdowns) when the item has a g/y

### Fixed
- Scanning a work card with a USB barcode scanner on the Scanner page did nothing; the code box now has the cursor from the start and catches scans even after clicking elsewhere on the page
- The same USB-scanner problem on the pick and packing scanner screens, the Pick List's Scan Cartons box (only the first carton registered) and the loom's mount-beam search
- Scanned work cards, cartons and lots are found even when the PC's Caps Lock is on
- Logging work order output now opens the new bag's label for printing straight away, as intended in 1.1.0; the save response was missing the new log, so the label never appeared
- The dashboard KPIs failed to refresh after every production log

## [1.2.2] - 2026-11-08

### Added
- Mounting a warp beam — from Stage on a weaving work order, Scan, or the loom's beam tab — asks who drew it in (Rumus) or tied it in (Sambungan) and over how many ends; the operator is picked from user accounts, or typed as a name for floor workers without a login
- The loom's beam list shows each mounted beam's drawing-in / tying-in record, with an Edit link for a supervisor to correct it
- A Drawing-in / Tying-in view in the Production Output report: ends per operator split by type, with a by-day breakdown and the beams behind it, exportable to Excel

## [1.2.1] - 2026-11-05

### Added
- Work cards print the work order's notes (e.g. the Beam ID typed on Plan Beaming) as a Catatan row; a customised card layout can add it from the designer as "Catatan (WO notes)"

### Changed
- Bulk printing work cards prints one work order per sheet, at the paper size set in the card's print layout, instead of four cards on an A4 page, so a roll (POS) printer gets one card per work order

## [1.2.0] - 2026-11-04

### Added
- Stock On Hand, Allocate from stock and the Pick Cartons dialog show how long one selling unit is beside a carton's count (e.g. "2 Pic @ 36 Yd")
- The pick readiness board shows Outstanding in the sales order's selling unit (e.g. "6 Pic"), with the kg beneath
- A Print Layouts help page

### Changed
- The in-app help is rewritten across every module to match the current screens

### Fixed
- Pick suggestions offer cartons packed in the order's own selling unit first, so Pic cartons packed for a Pic order are no longer passed over for older Gross cartons
- A carton packed in a different unit from the order is counted in the order's unit (1 Gross @ 144 yd = 4 Pic @ 36 yd) when it's picked, shipped, packed or allocated, instead of being added as if the units were the same; when no length links the two units, the figure shows in kg
- A long per-unit length in the Stock On Hand Qty column no longer spills into the UOM column

## [1.1.0] - 2026-11-03

### Added
- Logging a completion that produces a lot opens that bag's label straight away, ready to print
- Bag labels print the cone count logged with the bag (shown only when cones were entered)
- A per-carton note on the pack form, printed on the carton label

### Fixed
- Work orders in the "Others" tab (e.g. covering) get Bag Labels / Label buttons on their completion log, not just weaving, dyeing, beaming and setting

## [1.0.0] - 2026-10-28

### Added
- The sales order table shows each order's dispatched shipment codes as green chips under its status
- An account locks for 15 minutes after 10 failed sign-ins

### Changed
- A fresh install creates only the `admin` account, with `INITIAL_ADMIN_PASSWORD` or a generated password printed once in the startup log, instead of four demo accounts sharing `password`
- Passwords are hashed with PBKDF2; existing passwords keep working
- Lot labels title the beam yarn table "Material (berdasarkan BOM)", matching the work order card

### Removed
- SQLite support: the app now refuses database URLs that aren't PostgreSQL
- The optional Cloudflare tunnel service

### Fixed
- The work order code link on the manufacturing order panel finds the work order again
- Quarantine Packing no longer counts a lot-locking packing order's claim twice, which greyed out Pack over free released lots

## [0.45.1] - 2026-10-27

### Fixed
- Short-closing a partially shipped sales order asks for the reason in the app's own window instead of a browser popup

## [0.45.0] - 2026-10-27

### Added
- Short-close a partially shipped sales order with a reason. A sales order can no longer be closed before it reaches SENT
- Export to Excel on Stock On Hand (the filtered rows) and on the Production Output report
- The Stock On Hand footer shows the total kg of the filtered rows
- The Production Output report reloads live as completion logs come in
- Revoke an approved lab dip variant back to rejected, as long as its colour isn't used yet
- The sales order from-stock chip shows the held qty in the alt unit beside the kg
- Carton labels print the colour code, colour, combo and size on separate rows
- Lot labels for beam unmount leftovers print the warp ends and the beam's yarn components
- Opt-in LAN HTTPS (Caddy) so phone browsers can open the scanner camera

### Fixed
- Packing rejects go to the machine's defect store instead of being written off
- Carton labels no longer print 0 kg after a carton has been picked
- Production Output credits each log to the machine picked on the log, not to the WO's group
- The weaving monitor targets and projects the WO qty, not the MO qty

## [0.44.0] - 2026-10-25

### Added
- In-app feedback button: send a message, and optionally your name, with up to 3 screenshots. Reports are saved before sending and retried every 5 minutes, so they survive GitHub, the token or the internet being unavailable. The toast says when a report was saved for later instead of claiming it was sent, and an unsent message is kept for the tab's lifetime if the dialog is closed
- Search fields on the Pick Lists tab, the To Pick board and the Packing Orders page, searched server-side

### Changed
- Beam items with no putaway location now net in the BEAMING output store (Gudang Beam) instead of plant-wide
- Buttons, modals, windows, status chips, form sections, tooltips, table helpers, skeletons and empty states now come from the shared terras-ui 1.0.0 library, and every remaining search box uses the shared search field

## [0.43.0] - 2026-10-18

### Added
- New Production Run made to stock offers Color Code and Colors variant pickers for a colour-type finished good, not only when the run comes from an SO
- Lot Management and Stock On Hand name a lot's colour as code plus variant in one chip, e.g. 00001-B-6 · NAVY, also when the Color Library name only repeats the code

### Changed
- MRP net free counts on-hand only in each item's putaway location (and the zones and bins under it), so a remnant left on the production floor no longer cancels or shrinks a new run. Items with no putaway location still net plant-wide. The net requirement preview's Net from column names that location
- Locations read as the full Warehouse / Zone / Bin path wherever a bin name alone was ambiguous: Stock On Hand, the Stock Ledger report and print, MO putaway, the MO tab and sheet, the PR pull sheet and Quarantine Packing
- Sizes show the BOM target and range, e.g. L-72 (70-74), on the New Production Run qty inputs and preview, the Kartu Kerja, the pick readiness board, Allocate Stock and SO reservations

### Fixed
- Moving or adjusting coloured finished goods on Stock On Hand no longer fails with "Insufficient stock. Current: 0.0"
- Shipment dispatch, scanning an unsuggested carton onto a pick list, logging actual material use on a WO, and rejecting an unlotted completion after its MO's colour was set all use the stock's real colour and attributes, instead of failing or booking 0
- Filtering Stock On Hand by a warehouse includes stock booked straight onto the warehouse, not only its zones and bins
- Manual lots and packed cartons keep their colour and attributes on Quarantine Packing, Lot Management (also once used up), WO staging and Stock On Hand, and manual lots of different colours no longer merge into one Greige row
- The colour no longer shows twice when the Colors variant repeats the shade code, on WO, monitor, packing and SO chips and the SO printouts. The Kartu Packing prints WARNA as the variant and KODE WARNA as the code
- Beam unmount and leftover lists include warehouses without zones
- Moving a location updates its type and its children's, and refuses a move that would nest past warehouse > zone > bin

## [0.42.0] - 2026-10-13

### Added
- Allocate from stock on a sales order reserves on-hand finished goods to its lines, so a later Production Run only plans the remainder. It picks named packed cartons and pins them to the SO line, holding them from other orders and suggesting them first on that line's pick list. Each line shows its ordered colour beside the code, e.g. NAVY 00001-B-6
- New Lot takes an alt count beside the kg, e.g. 10 kg / 12 Pcs, and works out the kg from g/y when only the alt count is typed
- Stock on-hand shows a packed carton's alt-unit count under its base qty, e.g. 10 kg / 12 Pcs

### Changed
- Every size chip, label and printout reads "{size}-{target} ({min}-{max})", e.g. L-72 (70-74). This now includes packing orders, lot pickers, dispatch, batches and the quarantine packing variant column, which also shows the colour variant

### Fixed
- The Surat Jalan Perincian labels each carton with its alt unit, e.g. 1,79 Gross. Carton slots are fully ruled boxed cells, also when the layout is loaded from a saved one, and the dotted write-on option is gone
- The Surat Jalan WARNA column prints the ordered colour with its code, e.g. NAVY ( 00001-B-6 ), instead of the code twice
- A size range entered on the BOM after its MOs were cut now reaches those MOs and their lots
- A pack's over-book weight is spread across its lots pro rata, so one small lot no longer trips the weighing tolerance
- The SO table's Actions column and the Dyeing Monitor's Variant column are wider, so buttons no longer spill into Status and size, shade and colour chips sit on one line

## [0.41.0] - 2026-10-12

### Added
- A weighing tolerance lets small gaps between the scale and the book weight through, so they no longer block closing a packing order or completing a WO
- A new colour can be linked straight to an item, for shades lab-dipped outside the system
- SO fulfilment shows made, packed and shipped as one bar each against the ordered qty, joined in one box with inline labels. Lines nothing has touched yet read "not started"
- The pick list modal, Kartu Picking, Surat Jalan and Perincian show ordered, remaining, carton and summary quantities in the SO line's alt unit
- The dyeing monitor bar compares a run's actual time against the time the WO needs at its speed. That time is worked out from the lots staged to the WO, or from its qty when none are staged. The expanded row shows the time-to-weight arithmetic behind the bar
- The dyeing bath history shows each phase's duration as a connector between its two time stamps
- The WO list bar shows lots staged to dyeing and setting steps that haven't been processed yet

### Fixed
- Cartons can only be picked, staged and dispatched against an SO line that orders their size. A packing order for a sized line packs only that size, and the pack form preselects held lots first
- The carton label fits A6 landscape: a table with the QR code boxed beside it, and a PU- barcode underneath that encodes only the PU- number, with a quiet zone so it scans on small label stock
- The SO printout shows line qty in Yd with the alt unit under it, instead of the item's stock unit
- MO size chips all read "{size}-{target} ({min}-{max})". A blank range in the snapshot is filled from the live BOM size, and the list row uses the MO's own size snapshot, as the tree does
- When the output weighs more than expected, the WO log defaults material consumption to what the picked lots hold
- The WO list's staged qty sits on its own line, so it no longer runs into the Target / Done column
- New Color needs the `color_code.create` permission and keeps its modal open when a save is rejected. Variant edits now update other screens live
- The packing machine picker lists only PACKING work centers
- The app reaches the API through the Next.js proxy on the same origin, so forwarding only the frontend port is enough

## [0.40.1] - 2026-10-08

### Fixed
- Every printout prints a size with its target measurement and range beside the name, "L 72 (70–74) cm". This covers lot, output and carton labels, the Kartu Packing, pick list, Surat Jalan, SO Confirmation, SO table, Material Pull Sheet, SPK and stock ledger. A measurement appears only once the line's BOM measures that size, because two BOMs can give the same size name different measurements
- Sales Order lines show the size's target measurement ahead of its range. They used to show only the range and drop the target whenever a range was set

## [0.40.0] - 2026-10-07

### Added
- A new stock entry can book onto an existing lot of its item or a freshly numbered one, landing in the lot's own colour row instead of splitting it into a second variant. A lot of another item is refused

### Fixed
- Printouts show the size and colour wherever the order carries them. The client reported that only the SPK printed sizes:
  - The SO Confirmation's Article cell shows the line's size and Color Library shade
  - The Material Pull Sheet header lists each product with its sizes and quantities, read off the run's root MOs
  - The SO table print's Size column shows the line's size instead of its attribute values, which move into the Item column
  - The SPK names the size of a sized sub-assembly ("GREIGE (L)") and each child order's size and attributes
  - The Kartu Kerja materials table shows each material's attributes, as the SPK does
- The Kartu Packing reads its size from the SO line's size pick. It read only the legacy BOM-size pointer, which blanked the size on every line written after sizes were decoupled from BOMs

## [0.39.0] - 2026-10-07

### Added
- A hand-made lot can carry ends, size, combo, colour variant and colour code, the same identity a produced lot gets, so manually created lots net, print and pick like produced ones
- The SPK prints the size with its target measurement and the Sales Order's customer, resolving a shared greige order's SO through its root orders. The Material Pull Sheet prints the SO's customer too

### Changed
- A sales order's status can be set by hand only to DELIVERED or CANCELLED. Every other status is re-derived from fulfilment, so a manual READY can no longer claim stock that isn't packed
- Uploads are allow-listed by extension and non-image static files are served as downloads, closing stored XSS through uploaded HTML or SVG
- Reopening a COMPLETED manufacturing order needs the close permission
- A non-admin changing their own password must give the current one
- Role location scope (`allowed_locations`) now applies to lot actions, with a picked warehouse covering its bins; work-center-type scope applies to dyeing, setting and weaving runs and beam dismount, and category scope to an item's new category
- Stopping a weaving run goes through `/stop` and its permission — the run PATCH no longer accepts status or end date. A packing order PUT accepts only whitelisted statuses and audits its changes as a diff
- Deploys stop on the first error, dump the database before migrations, wait for healthy services and never overlap. CI upgrades the last release's schema through new migrations and fails on multiple heads or model drift
- Container logs rotate at 10 MB x 3 so a long-lived host cannot fill its disk

### Fixed
- The SPK explodes from the MO's planned components and matches each sub-BOM by variant, not item alone, so a colour variant's sheet no longer prints another variant's sub-BOM
- The dashboard counts READY and PARTIAL sales orders as open and judges readiness on packed stock
- Warp beams are recognised on screen by code and ends as well as category, through one shared check, so a beam filed under another category still gets beam handling in the BOM designer, WO completion and the scanner
- The lot picker filters to lots stocked at the location before applying its limit, so in-stock lots no longer fall off the list
- The Kartu Picking prints the shipment number instead of the pick list's legacy delivery-note columns
- The Kartu Kerja print date is stamped in the company timezone instead of the browser's
- The Material Pull Sheet designer previews a production run's real material requirements instead of an empty table
- The BOM designer opens from a deep link, and shows its linked sample, for items off the loaded page
- The lab dip request list sorts server-side on header click, so codes run in order across pages
- The lab dip and sample reports, the WO lot picker and the history pane drop stale responses instead of letting a slow earlier one overwrite the newer
- The mobile MO card rail colours DELIVERED and COMPLETED instead of rendering them gray
- A malformed id or value is answered with 422 instead of a 500
- The stock ledger refuses an uncapped `size=0` request
- Frontend lockfile patches the nanoid, source-map-js and dicebear advisories

## [0.38.0] - 2026-10-06

### Added
- Floor and delivery prints carry the size, colour and combo of what they describe. Kartu Kerja, bag/beam/lot labels, SPK Produksi, Kartu Packing, pick list and Surat Jalan print size (shipped lines split per size), colour variant and colour code; combo prints on every floor and delivery document; Kartu Celup prints size, combo and colour code
- SPK Produksi prints Lebar, Tarikan, P. Tulisan and Bandul Matang, each paired with its mentah side
- Beam labels print the producing WO's destination machine as TUJUAN MESIN in the header
- Audit changes render as old -> new in the Audit Log, the record history pane and item history
- The Audit Logs entity filter lists every entity type that has been logged instead of a hardcoded six

### Changed
- Every audit change is recorded as an `[old, new]` pair, entity types are written as their PascalCase model name, and every status move is logged as `STATUS_CHANGE`. Existing rows are backfilled where the old shape is unambiguous, so filters and per-record history match old and new entries alike
- Deploys target bie-temp instead of the Raspberry Pi, and the Cloudflare tunnel only starts on hosts that opt into it from their own `.env`

### Fixed
- An audit write no longer commits the caller's half-finished mutation, and a failed audit no longer rolls the caller back — audit rows are written under a savepoint
- A record's history pane names who made the change and the real action instead of a raw user id and "Event"
- Audit actions that had no status family are coloured
- A Kartu Kerja printed from the Work Orders list loads the full MO, so its components, colour, combo and (for dyeing) recipe print. An SPK printed from a shared component node does the same, so the greige sheet prints its BOM, machine and specs
- Kartu Celup's Warna row prints the colour variant instead of the recipe name
- A reprinted bag or beam label whose lot is empty keeps BERAT as a dash and prints the produced weight as a small removable "Awal" note beneath it
- A leftover beam's lot label prints its location and notes, and beam labels fall back to the MO's warp ends instead of a field the API never sent
- The Surat Jalan prints its Bruto total — shipment pick-list lines now carry carton packaging and weights
- The Stock Ledger print gets the 1000 rows it asks for instead of being capped at 500
- The api and frontend containers restart on their own after a crash or host reboot

## [0.37.0] - 2026-09-29

### Added
- Stock ledger rows show a Variant column of lot chips plus size, shade and variant attributes. The ledger sorts server-side, pages through the shared paginated fetch, and every movement source gets a consistent label and tone
- Dyeing monitor is laid out like the WO list: it pages server-side, lists every dyeing WO instead of a recent window, and expands to show per-WO phase history (match, start, complete) and bath history. No-bath WOs are greyed, columns are resizable, and you can filter by machine or machine group
- Kartu Celup prints filled per bath from Dyeing Orders, with item names, WO numbers and vessel doses
- Dyeing/setting lot picker pre-ticks lots already staged to the WO and folds other-size lots away, keeping "All" to the order's size
- Customer and supplier lists show 25 partners per page, with contact, phone and email in the table and in search
- Attributes, UoM, Categories and Locations tabs are rebuilt as two-pane lists or shared column browsers. The UoM tab shows what each unit holds and what packs into it, and Categories shows per-category item counts
- The frontend falls back to the serving host for the API base, so on-prem IP changes need no rebuild

### Changed
- Partner bulk deletes run in parallel instead of one by one

### Fixed
- A lot-less stock deduction draws its shortfall from the lots FIFO instead of driving the unlotted balance negative
- Beam ledger movements name their loom instead of a bare work center UUID
- Partner create, edit and delete are gated on their own permissions, and save/delete failures are shown instead of dropped silently
- Partner audit rows record a field diff, and create is written in one commit

## [0.36.0] - 2026-09-27

### Added
- Every printed document in the app now prints from an editable template in Print Layouts instead of hardcoded per-document markup: SPK Produksi (MO sheet), BOM sheet, Kartu Celup dye recipe, production-run material pull sheet, SPK Sample, pick list, Kartu Packing, carton label, lot label, bag/beam labels, Sales Order table report, Stock Ledger report, Sales Order Confirmation, Purchase Order, and Surat Jalan. The template renderer gained document-style layouts (text/logo blocks, plain labels, table footers, block signatures), letterhead fields, a decorative barcode, totals-box styling, page-breaking tables, per-cell row styling, group rows, stripes, and serif/mono/letter-spacing controls to support them
- The print designer opens directly from a print preview on the record being printed, not only from the Print Layouts page
- Dyeing monitor replaces its per-vessel card grid with a batch table comparing time-based output against WO qty

### Fixed
- Printing a mixed run of bag and beam labels keeps them in original scan order instead of splitting across print jobs
- Print headers keep the company name and logo again, read back from the master-data cache
- The WO list's inline edit row no longer wipes fields the user didn't touch, and its inputs/actions fit their columns
- Item and category edits broadcast to other open clients so their lists and dropdowns refresh
- A pick list can no longer be pushed to DISPATCHED directly through its own PUT — only the shipment dispatch flow can move it there
- Locations and Operations lists are served whole and in order instead of silently capped
- Beam detection uses the shared beam_service rule instead of matching on category name, so lookalike items aren't miscounted as beams
- Item lookups fall back to the full item index when the searched item isn't on the currently loaded list page
- An expired session now logs the user out — DataContext and settings fetches route through authFetch
- The dye recipe chemical picker works in the packaged Electron build, not only behind the dev proxy
- Stock ledger fetch is guarded against stale, out-of-order responses
- MO/Production Run pages no longer risk a crash from hook-order mismatch when crossing the mobile breakpoint
- Packing entries in the Audit Log render their print card like MO/WO prints
- Admin audit writes no longer block the async event loop on admin routes

## [0.35.2] - 2026-09-25

### Fixed
- A fresh install on an empty database now starts up: the backend builds the full schema on first boot instead of failing on the first migration

## [0.35.1] - 2026-09-25

### Fixed
- A fresh install no longer crashes on startup with a missing `greenlet` error: the backend now pins its database library so new servers install the same working versions as existing ones

## [0.35.0] - 2026-09-25

### Added
- A page that crashes now shows an error panel in place of a blank screen, and the sidebar and logout keep working so you can go somewhere else
- Each page remembers its active tab for the rest of the browser session, including the inventory category tab across navigation and refresh

### Changed
- The sidebar is reorganised: production execution pages have their own section instead of sitting under Engineering, warehouse pages are split out of Sales, and Audit Logs now sits under Administration
- The sidebar remembers its scroll position and no longer shows a scrollbar

### Fixed
- API errors reach the screen: validation failures show readable details, and server errors come back as JSON with CORS headers so the frontend can display them
- The dashboard no longer crashes for users without permission to view manufacturing
- Roles granted only attribute view permission can now see the Inventory section
- The database settings tab stopped reporting the system as offline
- Classic-theme horizontal scrollbar thumbs are shaded top to bottom instead of sideways

## [0.34.0] - 2026-09-24

### Added
- Column widths can be dragged on every list grid, not just the three widest ones; a table opens on its own default layout each time instead of restoring a saved width that could collapse the grid
- Every route draws its own matching loading skeleton on boot and navigation instead of one shared table shape, and the boot shell now fills the same layout the real page will use — the login screen paints its backdrop immediately instead of a blank white page, the dashboard keeps its panels and MO list on screen while their numbers reload, and a fast load never flashes a skeleton it didn't need
- Editing attributes, locations, partners, units, or routing now broadcasts a master-data update so other open screens refresh instead of going stale
- Sample and lab dip rows are flagged when a photo is attached

### Changed
- Tooltips no longer use the browser's native `title=` popup; they render as a themed dark-gray surface

### Fixed
- A background refresh that fails now tells the user their data may be stale instead of only logging it to the console
- The backend refuses to start without a `SECRET_KEY` set instead of falling back to a published default — a deploy that forgot to set it was signing tokens anyone reading the repo could forge
- Setting runs load again; a migration for `setting_runs.color_matching_at` had been left out

## [0.33.0] - 2026-09-22

### Added
- Dashboard leads with what's owed, when it's due, and how much can ship, ahead of the KPI tiles
- Database snapshots now carry uploaded images and PDFs (logos, BOM files, sample photos), not just the database dump
- Restoring a snapshot shows live progress and its outcome instead of an endless spinner, and any admin can watch a restore in progress, not only the one who started it
- A packing order can hold its own hand-picked lots instead of only running against an MO; its kg progress is measured against those held lots, scrap is stacked on the progress bar in red, and the order delivers automatically once every held lot is packed out
- The samples list marks unread requests with a rail and can be filtered to unread only; a request is marked read when its row is opened and stays read for whoever last changed it
- Sample variant chips show the attribute's colour swatch and share the same colour/combo palette as the rest of the app

### Changed
- Dashboard panels rebuilt on the shared list and tooltip primitives
- Boot shell matches the real page chrome and fills the viewport
- Sample category renders as a toned chip; list rows have a steadier height and more left-edge room; the read/unread dot responds to hover

### Fixed
- A weighed carton's derived count keeps two decimals

## [0.32.0] - 2026-09-21

### Added
- Everything about a dye bath — volume, liquor ratio, rope count, speed, load, and the chemicals actually weighed — is now configured on the Dyeing Orders run itself; the WO completion log and printed Kartu Kerja no longer carry a bath panel or dose sheet
- Dyeing and Setting Orders can be grouped by shade and set up in bulk: one bath or one stenter, configured once, covers every work order sharing that shade
- Rope speed and dye speed are picked from a curated shade-depth list ("Tua/Sedang/Muda") instead of typed as a bare number, so the vessel monitor and the Dyeing Orders bath panel always agree on the rate
- A quarantine lot locked to a packing order can only be drawn down by that order, and the order can't be closed while a locked lot still has stock on the desk
- Lot labels can be reprinted for any lot from the Lot page's "..." menu
- Units are created from a "New UOM" window instead of an inline field in the toolbar

### Changed
- Packing target derives from the order's sampled grams/yard, with the basis printed on the packing card
- Categories tab restyled to match its Attributes and UOM siblings

### Fixed
- Sales order edits no longer 422 when a line has no BOM picked
- Unit and attribute save failures now tell the user why, and the entry survives a page reload instead of disappearing
- Creating a packing order lands on the packing order table, not the pack panel
- Dyeing monitor clock is stamped by hand instead of off the bath
- Setting up a bath from a whole shade group works correctly — ticking a row leaves that order out, it isn't required to include one

## [0.31.0] - 2026-09-17

### Added
- Dyeing runs can be stamped as color-matching before the bath starts, a new phase between PENDING and IN_PROGRESS; a run may skip it entirely if the floor goes straight to the bath
- The dyeing vessel monitor reports phase times (color matching, bath) per run instead of only the running state
- Dye batch speed is set as one picked rope speed instead of derived from rpm times machine geometry times lines — two of those three factors were nothing the floor could check, so a mistyped rpm read as a real measurement hours later. Dyeing efficiency no longer shows an on-target/below-target read, since a dye vessel has no contracted daily rate the way a loom does
- Bag and beam labels print a "Komponen Terpakai" band listing the components actually consumed for that unit, flagging any item substituted for a BOM line with a SUB tag
- A packed carton can be split down to the quantity an order actually owes; the split child keeps its own package number, tare, and packed-for-SO tag so it still shows up in pick-list suggestion and prints its own label

## [0.30.1] - 2026-09-15

### Fixed
- Work Queue nets stock by size as well as by variant, matching the MRP ledger, Booking Stock and the Production Run material requirements. A size is a physical difference — 77 cm XL greige cannot be dyed for a 72 cm L order — but the queue pooled them, so an L order read as having 22.6 kg of material it could never use, and the XL order behind it, which owned that greige, was told it had only 5.9 of the 27.1 kg it needed
- Work Queue's material table shows the size each demand is stocked at, so the Free pool and Allocated figures name the pile they were drawn from

## [0.30.0] - 2026-09-15

### Added
- Work Queue's Have column header sorts the list ascending/descending, alongside the existing By date / By readiness chips
- Work Queue's color column renders as a swatch chip instead of a bare code
- Work Queue shows the full variant chip set per row instead of a truncated code
- Work Queue's WO and MO codes link through to the Work Orders and Manufacturing Orders pages
- Work Queue's material table renders item attributes as chips

### Changed
- Work Queue's rank and work order columns rebalanced for the new sortable Have header

### Fixed
- Work Queue stock allocation now matches demand to stock by the same variant-substitution rule the rest of the stock layer uses, instead of an exact `(item, variant_key)` match — an unattributed component demand used to read 0 against a fully-stocked keyed bucket and report a false shortage
- Work Queue's lot chips wrap instead of forcing the row to its min-content width, which used to push a well-lotted material's row off the right edge of the panel
- Chip tooltips no longer fire when the `title` only restates the chip's own visible label

## [0.29.0] - 2026-09-14

### Added
- Dashboard shows a Production Deadlines calendar in its main row, alongside Recent Movements and Warehouse Distribution

### Changed
- Classic (XP) is now the app's only interface style; Modern theme and its Settings toggle are gone, plus all dead modern-only code paths across the app
- SearchField, FilterChipBar/SegmentedBar, LogoutButton, Toast, ProgressBar, and interface-scale zoom now come from the shared terras-ui package (bumped to 0.19.0) instead of local copies

## [0.28.0] - 2026-09-13

### Added
- Sales-order and pick-list fulfilment is measured in the item's alt selling unit (e.g. yards) instead of raw kilos, end to end: the To Pick board, pick suggestion coverage bar, and carton quantities all read in the unit the order was written in
- To Pick board shows whole-order fulfilment per row, sortable column headers, and a ready-to-pick filter as segmented chips instead of a single checkbox
- A rejected lot can be reassigned to another item instead of only being disposed of
- Picked cartons carry their own variant identity (colour/combo) through the pick list, and the dispatch deck shows carton identity chips at verify time
- Pick list expanded rows and the pick modal show each carton's contents and quantity unit in their own column
- Database snapshots can be deleted from Settings, and their row actions moved onto the shared action button

### Changed
- Packing and pick list detail panes are laid out so the carton table gets the primary space
- Sales order line fields sit on one input row

### Fixed
- The Surat Jalan number is always issued from the numbering series; a typed value can no longer override it
- Packing order line picker locks to the scanned lot's size, colour and combo, and shows the lot's size chip
- Database snapshots sort by the timestamp in their filename instead of inode creation time, which drifted after a restore
- Creating a pick list no longer bounces off the To Pick board
- Pick-line scan state renders as a status chip, prefills the QC inspector, shows the stock UoM on every quantity, and hides order lines outside the pick list's own coverage
- A confirmed pick carton no longer jumps to the bottom of the list and greys out as if the pick had been refused
- Icon-button tooltips sit beside the button instead of covering the next action, and no longer fire on passing mouse travel

## [0.27.0] - 2026-09-10

### Added
- Packing orders support a weigh-only pack basis: goods cut to weight are logged by scale reading alone, with the piece count derived from the order's sampled g/y at the moment each carton is packed, instead of requiring a counted-pieces entry that doesn't exist on the floor for these lines
- Packing list shows the order's own variant (with its colour swatch) in a dedicated column, and the picker surfaces the order line's selling unit and the piece-to-weight factor behind the carton totals
- Item import runs as a modeless panel, so the inventory list stays usable while an import is in progress
- Print layout designer: place fields onto a section from a palette, and name, link and zoom sections directly on the canvas

### Changed
- Item event log lives in an expandable row on the item list instead of its own view, and the item list's row actions move onto the shared action button, matching the rest of the app
- Packing order and pack modals are pared down to the figures the floor actually needs: the packaging plan step, box-size field and explanatory captions are gone or moved into tooltips, and the carton list is retitled and grouped one progress column per unit
- Print layout designer chrome is rebuilt from the shared UI primitives

### Fixed
- A saved print layout now actually reaches the printout: band-hide overrides, the signature band's top border, and drag-resized column widths were all being ignored at print time
- Packing progress figures sit above their bar instead of squeezed beside it, so narrow columns don't clip the numbers
- Print layout designer: the drop indicator snaps to the row/column it will use, dragging tracks pointer position instead of raw mouse movement, and the designer's chrome scales with the app's zoom level
- Clipped text only offers an auto-tooltip when it's actually single-line truncated (`nowrap`), not whenever a wrapped block's measured width drifts a few px from zoom rounding
- A weaving run's efficiency no longer counts its still-running first day or its already-ended last day as a full working day, which had been halving day-one efficiency numbers

## [0.26.0] - 2026-09-08

### Added
- Dyeing and Setting orders tabs rebuilt as a work-order list with an expandable supervisory row per order, matching the rest of the app's list views instead of their prior bespoke layout

### Changed
- The sign-in screen now uses the shared Terras login component, keeping look and behavior consistent with other Terras apps
- Create Run is now a shared action button, and its modal is modeless so it can stay open while working the rest of the screen

### Fixed
- The sign-in screen showed a white band at the bottom on any UI scale below 100% — its viewport now lines up with the app's zoom
- Work queue's clipped order codes now pop out in full on hover instead of staying truncated
- Work queue reports the real substrate requirement in the item's own unit instead of a raw beam-slot count, for beam-gated rows too

## [0.25.0] - 2026-09-07

### Added
- Staged material can be returned from a work order line — the exact reversal of staging, so material picked to the wrong line no longer has to be consumed just to leave it. Beams are refused on purpose: a warp is a loom resource pegged to the work center, not the WO, and comes off through beam dismount instead
- Dyeing Kartu Kerja prints the weighed dye doses computed from the actual bath volume, alongside the planned g/L sheet
- Dyeing rate modal is modeless, so it can stay open while working the rest of the screen

### Changed
- Dyeing bath volume is taken when the dyeing run starts, not at completion, and the planned volume set when the work order was cut carries through as its default — doses calculate off the real bath the floor filled instead of a rate applied after the fact
- A dyed batch produces one output lot instead of two
- A dyeing run's status derives from its work order instead of being tracked independently, so the two can no longer disagree about whether a bath is done
- Manufacturing Orders list and toolbar now use the shared list/toolbar primitives, matching the rest of the app

### Fixed
- The floor scanner's material check used a `line.is_percentage` field the schema does not have, so it silently fell back to the wrong formula for every percentage-based BOM line and disagreed with the MO page; both now share one calculation
- Editing a work order after output has been logged against it no longer silently orphans that output — its work center, routing step, input/output locations and qty (below what's logged) are frozen once a completion exists; cancel and cut a new one instead
- A rejected lot pushes updated MO progress (good vs. rejected totals) to other clients, not just a status ping — progress bars no longer kept showing the rejected qty as done
- Manufacturing order code uniqueness is checked before creation instead of relying on the database to reject a clash, so two planners proposing the same code get a clean error instead of a 500
- Bulk mark-printed on work orders enforces the same work-center scope as the single-WO route, so a weaving-scoped user can't mark dyeing cards printed by batching the request
- A printed MO renders the BOM/recipe it was actually built against (snapshotted at creation) instead of the live BOM, which may have changed since
- Work order delete broadcasts to other clients so the row disappears everywhere, not just for whoever deleted it
- Logging an MO completion broadcasts the resulting stock and work order events, so other open screens pick up the change
- Work queue no longer reports a work order as waiting on an earlier routing step — that gate was already dropped from the completion route, but the queue verdict still showed it as blocked
- Automatic MO/work order status transitions (e.g. reopening a closed order on a lot reject) are recorded in the audit log with before/after values, and MO/work order audit entries use one consistent entity-type spelling
- Manufacturing order list rows no longer remount when paging, and the unreachable BLOCKED status chip is gone
- Navigating to a work order uses the router instead of a full page reload

## [0.24.0] - 2026-09-06

### Added
- Dyeing machine monitor grid (Engineering nav), mirroring the weaving monitor's loom cards for dyeing vessels
- Dyeing machine efficiency is measured in yards against reel speed (RPM × yards/rev × lines ÷ wall-clock minutes) — a different formula from weaving's, since a dyeing vessel's throughput unit is yards on the reel, not picks on a loom
- PR material pull sheet's beam lines show warp ends alongside the other beam specs

### Fixed
- A QC-rejected piece and a split lot both now trace back to the lot they were cut from; a backfill migration repairs genealogy for lots split or rejected before this fix
- Bag and beam labels print the lot's current remaining weight instead of a frozen completion quantity

## [0.23.0] - 2026-09-05

### Added
- Packaging Types master page tracks the boxes the plant stocks, with a tare weight per type; a custom box is weighed at pack time instead of carrying a default nobody means
- Packing an order picks the packaging type per carton, and each carton snapshots the tare and gross weight (net + box) it was packed with, so a later tare correction never rewrites an already-printed label
- Gross weight prints on carton labels and the Surat Jalan alongside net weight, since the carrier bills on the gross figure
- Packing order form takes a sampled unit weight for the cloth actually being run, overriding the item master's estimate (taken at style development) for that order's alt-unit conversion
- Packing progress shows a pieces bar and a kilos bar side by side, since a light run can read 100% of pieces at 96% of kilos and packers need to see the real gap

### Fixed
- Clicking a pack section's caption no longer fires whichever action button (+, All/None, pin) happens to sit in it; the packing modal is also wider so the carton grid stops scrolling sideways

## [0.22.0] - 2026-09-04

### Added
- Weaving can be staged by scanning a beam's own printed label instead of only the bag it travels in, so a beam separated from its bag — or re-mounted onto a different one — can still be staged correctly
- New Packing Order's Sales Order picker is searchable instead of a long plain dropdown
- New Packing Order's order-line badges are a checkbox picker, so multiple lines can be selected at once instead of one at a time
- Quarantine packing shows the work order that produced each lot as its own column
- Stock on-hand grid gained a WO column split out from the MO column, and clicking a lot's MO/WO chip filters the grid to that order

### Changed
- Quarantine packing grid splits Item and Sales Order into their own columns instead of combining them
- Stock on-hand grid's search bar and MO/WO columns are wider, and the search placeholder now mentions WO

## [0.21.0] - 2026-09-03

### Added
- Packing orders now target and fulfil on pieces packed rather than kilos weighed. A carton's piece count is the planned quantity — kg is only its estimate — so `qty_target`/`qty2` and progress are driven off the alt count, cartons split by the piece count per box instead of dividing a kg figure, and completions count packed pieces straight from the cartons. A creation-time check rejects a target that contradicts the stated alt count (e.g. a target authored in kg that doesn't match the piece count beside it) instead of silently packing to the wrong figure
- Packing order list shows a pack progress bar per order, in the same thin-bar-plus-qty-line style as the Sales Order table's MO progress cell
- New Lot modal's item field is a searchable picker instead of a plain dropdown
- Manual lot creation can post an opening quantity at a chosen location, instead of only creating an empty lot

### Fixed
- Sales order line quantity is read in the item's stock UOM everywhere packing touches it, instead of the line's raw yards — a line authored in yards was being packed as if it were already in the stock unit
- Packing from a Quarantine deep link inherits the sales order line's alt selling unit again; the linked SO could be SENT (partially shipped) and fall outside the open-orders list the picker searched, so the order — and the alt unit it carries — silently went unmatched
- Shared action buttons (modal close, print, pager) no longer submit the form they're rendered inside, now that they're explicitly typed as buttons rather than defaulting to submit

## [0.20.0] - 2026-09-03

### Added
- Production quantity formula is configurable per size (or a single `*` rule for every size) instead of hardcoded, seeded with the existing formula so nothing changes until it's edited. It can be edited from Settings > General or, without leaving the run, from the Production Run modal's own modeless dialog
- Dye Recipe list shows a colour swatch chip for the recipe's colour code and its derived colour variant, so recipes read like the Color Library instead of a bare code
- Color Variants and Combo Library pages gained a swatch grid view (alongside the existing list), with colour and family chips, multi-colour band swatches for compound mill codes, and slimmer list columns to make room

### Fixed
- A dye recipe's colour variant chip is derived from its linked Color record instead of matched against the MO's attribute values, so a recipe whose own attributes disagree with its Color library entry now shows the right variant instead of none or a wrong one
- Color Variants defaults to the list view again (the swatch grid had become default) and remembers whichever view was last chosen
- Production Output and Fulfilment bars on the Sales Order table top-align in their cell instead of centering, so they line up with neighbouring rows instead of drifting when a cell wraps

## [0.19.0] - 2026-09-02

### Changed
- A sales order now states the size that was ordered without naming a recipe, and the BOM is picked on the Production Run. One item can own several BOMs and sizes live on the BOM, so the size dropdown stayed empty until a recipe was chosen — which made sales take a shop-floor decision at order entry, on an item whose recipes they cannot tell apart. The size list is now the union of every candidate recipe's sizes, and the planner resolves the chosen size against the BOM they pick. A measurement in cm only shows while a single recipe owns the line, since two recipes can call the same size 60 cm and 67 cm. A line that does name its recipe still carries it, and pre-fills the Production Run exactly as before
- The Production Output column measures how much has been produced rather than how many work-order steps are ticked. Work orders are created by hand as dispatch decisions, so the step denominator was authored after the fact and the bar read 0% for the many orders carrying no work orders at all. The bar now folds in the pegged component orders behind the line — greige, warp beams — weighted one share per BOM level, so four warp beams don't outvote the cloth; the tooltip breaks out each component's own share, and the step list survives only to name the stage the floor is on

## [0.18.1] - 2026-09-01

### Fixed
- Material availability is netted per size instead of pooling every size into one figure. Sized components are made and lotted per size — 67 cm M cloth cannot be cut for XL — but an XL requirement matched against the M rolls on hand, so a run was planned short of the fabric it actually needed. Booking Stock and the Production Run material requirements bucket the same way and list one row per size; the pull sheet and the requirement row name the size, and the lots offered against a row are only that size's lots. Stock whose size was never recorded stays substitutable, and is handed to the sizes that need it rather than shown in full on every row
- Staging moves the whole lot that was picked instead of clipping it to the step's remaining shortfall — a 12.5 kg lot staged against a 12.4 kg step left 0.1 kg of the same lot behind in the store, which is not a state the floor can act on. A staging claim now also dies with its work order, so surplus left on the line by a finished run is the next order's material instead of stranded
- A sales-order line's alternative unit can be changed after the line is added. The Alt Unit column could only ever be set while drafting a new line, so reopening an order to correct it did nothing
- A sales-order line's base quantity and its alternative count stay locked to the unit factor in both directions, so a line can no longer read "600 Yd" beside "6 Gross x144 Yd = 864 Yd". Lines saved before the lock existed are flagged where they disagree rather than silently rewritten — only a human knows which figure was ordered
- The brand wordmark font is vendored into the repo instead of pulled from Google Fonts at build time, where a single network timeout failed the whole Docker image build

## [0.18.0] - 2026-08-31

### Added
- The live-event bus now logs every event it publishes, so a client that reconnects after a drop replays what it missed instead of just picking up wherever the feed resumes
- Each screen now subscribes only to the live-event topics it actually reads, instead of receiving (and discarding) every event that fires anywhere in the app
- A manufacturing-order completion or rejection now pushes its full progress (qty, status, percent) on the socket event, so the board updates in place instead of triggering a refetch
- Settings > Database shows live-event bus health — connected clients, queue depth, drops, publish latency, uptime — so a degraded feed is visible instead of inferred from user reports
- App chrome shows a "LIVE UPDATES OFF" badge once the socket has been down for a few seconds, so a stalled board reads as stale rather than quiet

### Fixed
- `/ws/events` now authenticates its handshake and filters every event by the connecting user's permissions — previously any authenticated socket received every live event regardless of what that user could view
- Users holding a legacy broad permission (granted before the view-permission split) no longer go dark on live updates for the views that permission still covers
- One client on a stalled connection can no longer hold up event delivery to every other client on the same worker — sends now queue per-connection, and a backed-up client is dropped and left to reconnect instead of blocking the broadcast loop

## [0.17.0] - 2026-08-30

### Added
- Packed cartons carry their size, shade, combo and attributes forward from the lot that fed them, printed on the carton label and shown wherever a carton is listed
- Packing refuses a carton that would straddle two sizes — a box holds one size, so its label can name it — and warns before the split happens rather than minting an unlabelled carton
- The pick readiness board names the item and variant (shade/size/combo) behind every order line, not just the order total

### Fixed
- A quarantine claim now takes only a packing order's still-open quantity (target minus packed), instead of locking a lot's whole quantity for the life of the order — a fulfilled order that never formally closes no longer keeps released stock greyed out
- Confirming a quarantine disposition no longer re-sorts the row out from under the cursor or rewrites its decision date — a no-op re-confirm leaves `quarantine_status_at` alone, and the page holds its arrangement until the next real reload

## [0.16.0] - 2026-08-30

### Added
- On-hand finished goods netted away by a production run are now reserved to that sales order (a new `stock_reservations` table), so the next order's netting no longer claims the same pile of stock a second time
- Booking Stock shows reserved qty alongside on-hand and incoming, and its "how is this calculated" modal documents where the number comes from
- The Lot page gains type tabs (classified by the producing work center), a category tree filter mirroring Stock On-Hand, and a searchable Item filter
- Stock On-Hand and the Lot page show a lot's colour swatch consistently, falling back to the Colors attribute value's hex when the lot itself has none

### Changed
- Beam dismount is now weigh-and-relot only — every dismount strips and weighs the remnant into a new lot instead of leaving a plain unmount path; the loom's beam picker accepts a scanned lot number to mount directly, and a freshly dismounted leftover's label prints automatically
- Stock On-Hand and the Lot table both move variant chips into their own Attributes column (off Item), and Stock On-Hand's Ends column now reads the lot's own ends and sits next to Item
- The Lot table's Item column (renamed from Product), WO/MO/PR column widths, and classic-theme header gradient are aligned with Stock On-Hand; MO/PR table headers migrate onto the shared `lvThead`/`lvTh` primitive

### Fixed
- `BatchConsumptionResponse.manufacturing_order_id` accepts null — packing-sourced consumption rows peg to a packing order instead of an MO and were 500ing lot trace

## [0.15.0] - 2026-08-29

### Added
- The in-app Docs help section is rebuilt on the login screen's brand theme, with content updated to match current features
- Booking Stock's calculation panel gains a modeless "how is this calculated" explainer with English/Indonesian tabs
- Packing now supports logging a loose reject directly at pack time; the redundant Qty to Pack field is removed
- The pick-list planner can uncheck suggested cartons before creating a pick list, instead of taking every suggestion as-is

### Changed
- Shipment loading-deck rows get a per-row Stage action, and Reopen/Confirm Dispatch are promoted to row action buttons for verified shipments
- A shipment's carton load is now verified by scanning cartons instead of ticking manual checkboxes
- Pick list cartons get their own checkbox and package-number columns
- Administrators can now self-verify a shipment they staged themselves
- Pick lists move to Staged immediately, and the print modal now captures delivery-note details
- BOM, Combo Library, and Colors Variant row actions (Edit/Delete/Rename) are consolidated into a single ⋯ menu; the BOM expanded view's component table uses the shared sub-table styling and its print action is icon-only

### Fixed
- The BOM expand-row frame is visible again, the BOM code chip is truncated instead of overflowing, and the unused Start Production Run action is removed
- The CodeChip clip-popout no longer overflows the viewport on long codes
- Carton expectations no longer go stale after `box_index` was added
- The boot/loading skeleton now matches the real sidebar's colors and brand icon
- The in-app docs reading pane uses a light surface instead of the dark brand gradient

## [0.14.0] - 2026-08-27

### Added
- Packing orders show color and SO chips on the table, resolved from the order's finished-good variant and linked sales order

### Changed
- The shared WO/MO/PR lot column splits into three sortable columns (WO / MO / PR), narrowed and truncated with the shared chip popout on overflow; the WO list's variant chips move into their own column off Product
- A lot's colour swatch resolves through one shared fallback chain, falling back to the MO's Colors attribute hex when the WO has none, and no longer doubles the colour chip when its code and name match
- Native title tooltips are parked up front so they never stack with the custom tooltip layer, and the classic theme's tooltip switches from yellow to blue
- Pick list's coverage bar uses the shared ProgressBar component instead of a hand-rolled bar
- Packing order detail panel is wider and chips the carton's lot code

### Fixed
- A lot staged to a work order is now reserved to that WO instead of remaining pickable by any other WO drawing on the same item — staged material could otherwise be double-committed
- Staging and consumption posted batch stock under the wrong (empty) variant key instead of the lot's actual variant, which missed the balance row and reported "Insufficient stock, Current: 0.0" for a lot the picker could see on hand
- Packing an explicit box list across multiple lots split a physical box into a separate carton at every lot boundary, so 3 boxes over 6 lots minted 6 packed units instead of 3; they now merge back into one packed unit
- Quarantine's claimed-lot indicator no longer shows a doubled tooltip

## [0.13.0] - 2026-08-27

### Added
- Avatars now render from Dicebear pixel-art recipes instead of hand-drawn sprites, with a rebuilt picker on shared chrome that shows a hover-to-try-on preview and a mouth colour slot; roles get a default avatar template so a fresh executive account doesn't roll a party hat, seeded onto Administrator and Manager
- The sidebar user button forms into a staff ID card around the user's avatar once their username is confirmed, and the login screen shows the signed-in user's own avatar and is branded as the Terras suite rather than a generic ERP login
- Scheduled recurring database backups
- Pack cartons are entered as count x qty each instead of one row per box, with a plus button to add lines

### Changed
- Settings is now entered from the sidebar avatar pill instead of a separate nav item; the settings shell is viewport-sized so it stops resizing between tabs, and panels lay out in columns instead of one full-bleed stack
- `/stock-on-hand` is consolidated into `/stock`, closing the deprecated desktop stock-entry route
- Scanner entry screen reworked onto the shared mobile scan-terminal chrome
- Application name editing is restricted to admins
- Routing's work-center code column is wider so nested codes stop wrapping

### Fixed
- Quarantine's "claimed by an open packing order" lock and the packing lot picker now scope by colour variant instead of item+location alone — one colour's open packing order no longer greys out or offers every other colour of the same finished good
- Tooltip layer raised above the modal tier; the sidebar ID card's double tooltip is replaced with a glimmer hover; the login form no longer echoes every label and button on it as one giant tooltip at narrow widths

## [0.12.0] - 2026-08-26

### Added
- Packing orders and pack events record which packing machine was used, selectable per order and per scan event
- Cartons can be packed and labeled in the sales order's alt selling unit instead of only the item's stock UOM, with the conversion carried through the packing card, the packed-unit label, and the scanner flow
- Every packed carton now requires a weighed net weight from the packer's scale before it can be logged — a carton could previously print a label with a blank N.W. line and an empty net-weight barcode; kg-based items can instead derive net weight from qty when there's nothing to weigh
- Machine output reports break packing output down per packer, from the account that actually logged the completion, not just per work order
- Setting work orders can now stage scanned bag lots as input, matching the existing dyeing flow — setting output also mints its own `SET-` traceable lot so `BatchConsumption` genealogy doesn't dangle with a null output batch on a bag-fed setting step

### Changed
- BOMDesigner and BOMAutomator's groupbox chrome is now the shared `LegendPanel` used elsewhere in the app instead of a hand-rolled notched fieldset
- The weaving monitor boxes each WO run as its own card section, with Performance, Targets, and MO Completion Projection nested inside it as subsections instead of each sitting at the same level as the run header

### Fixed
- The Log Packing button now states why it's disabled instead of just sitting greyed out, and box-count parsing is aligned with the rest of the packing flow
- LegendPanel's legend chip no longer gets clipped by its container's border or edge, and containers whose first LegendPanel had no room above it now have top padding
- The New Lot modal is modeless like every other batch modal

## [0.11.0] - 2026-08-25

### Added
- Leftover warp stripped and weighed off a beam at dismount re-lots into its own trackable lot (`parent_batch_id` pegs it to the parent beam), instead of staying merged into a batch-less pool the next loom couldn't pick by lot; the scale-vs-system difference writes off against the retiring parent beam, not the new lot. The weaving monitor's Beams tab can also mount a beam directly, not just dismount.

### Fixed
- The WO leftover-beam button now reads the loom's actual beam mounts instead of the dead batch-less-pool endpoint, which could only ever 400 once warp stayed lotted for its whole life on the loom; `POST /work-orders/{id}/leftover-beam` is removed.
- Classic-theme buttons missing the `xp-btn` hover class now get a consistent hover state across the app.

## [0.10.0] - 2026-08-24

### Added
- Weaving Monitor has a running-only filter, backed by a toned idle `ToggleChip` variant

### Changed
- Weaving Monitor loom cards are rounded, a loom running several WOs pages them in one tile instead of stacking a card per WO, and cards lift on hover; the machine drill-in modal's window chrome now matches the loom's status color, its tab strip is pane-toned and full-bleed, and its run cards are boxed
- Work Queue's expanded row uses the shared sub-table primitives instead of a hand-rolled table
- Stock On Hand's attribute badges and the UOM conversion badges render through the shared `Chip` primitive
- `TreeSelect`'s trigger, panel and rows are rounded onto `BUTTON_RADIUS`, matching every other control
- The sidebar and mobile header show the app icon instead of brand text, with a hover animation, and the sidebar's brand block is joined to the app header as one top band; the System Admin button picks up the standard radius too
- Remaining hand-rolled view shells (Colors, BOM, and others) are rounded onto the shared frame radius, and every page shell settles on one title-bar height
- Hand-rolled font stacks are consolidated onto shared typography constants (`modernFont`, `CODE_FONT`)

### Fixed
- The custom tooltip no longer stays open when the pointer moves into a nested `data-no-tip` zone
- Classic checkboxes and toggle chips have consistent hover ring/glow styling

## [0.9.0] - 2026-08-24

### Added
- Color variants — the values of the `Colors` system attribute — have their own endpoints (`POST`/`PUT`/`DELETE /colors/variant-values`), scoped to that one attribute, which is what makes `color_variant.create/edit/delete` a real grant. The tab used to post straight at `/attributes/{id}/values`, so a role ticked Color Variant Create saw an enabled button and got "Missing permission: attribute.create" on submit; the only way to unblock it was plant-wide attribute power over Materials, Combo, Wash Bath and every other value list
- A `docker-compose.dev.yml` overlay runs the stack with hot reload — `uvicorn --reload` over a bind-mounted `backend/app` and `next dev` Fast Refresh — so a code change no longer needs `up -d --build`. Dev images tag `:dev` and the deploy workflow passes no `-f`, so production is untouched

### Changed
- Every page, dialog and print frame wears one shared title bar. Seven page shells each hand-declared the same classic/modern pair and four more kept inline copies, so the blue gradient lived in eleven places; with it in one place, opening a dialog can dim the page chrome behind it the way a real window loses focus, while dialogs keep a literal gradient so they never dim themselves
- Buttons and inputs render from one shared face with four tones, dropping 70+ local `xpBtn`/`xpInput` copies, and all 16 print modals share one footer and one window close button
- Tab strips are all the shared `Tabs` component — the manufacturing page and the MO expanded row had a second style of their own — and the active tab's underline now animates in on hover
- Corner radii are concentric: `WINDOW_RADIUS` for window and dialog frames, `SECTION_RADIUS` inside them, `BUTTON_RADIUS` for controls. Form sections were rounder than the dialogs containing them, which reads as a section escaping its frame. Scrollbar thumbs, the searchable-select trigger and the view shell itself follow the same tokens
- Form section headers are flat blue with the label alone; the circled step numbers implied an order the fields don't have
- Form errors render through one shared `FormError` banner instead of three hand-rolled copies, and the user form modal is `xl` with its fields paired two-up instead of one long column
- The Colors page is reachable by a role holding only `color_variant.*`. Both the section and the tab gate on any of the page's grants, and the page hides whichever tab the user has no grant for — a variant-only role could previously reach `/colors` by URL but never see it in the nav
- Adding a color variant shows the color picker up front rather than behind a checkbox

### Fixed
- The app header runs full-bleed instead of being inset by the page gutter
- Adding a color variant that already exists says which one it collided with, matched case-insensitively, instead of silently doing nothing — variant matching is by label, so two rows differing only in case are two variants the floor reads as one
- Deleting a color variant still referenced by items, stock, orders or BOMs explains that instead of failing on a database constraint

## [0.8.0] - 2026-08-23

### Added
- Hovering anything with a `title` shows the app's own tooltip instead of the OS one — XP pale yellow in classic, a dark bubble in modern, with `role="tooltip"` and `aria-describedby` wired up. `GlobalTooltip` delegates from `document`, so the next `title=` anyone types is themed without them knowing the file exists. Rich or multi-line content uses `<Tooltip content>` directly
- Text clipped to an ellipsis with no `title` of its own gets a hover showing it in full, which is the only affordance an ellipsis ever had
- A `Chip` too narrow for its cell re-renders itself unclipped, in place, on hover — a badge does something better than a tooltip, so chips opt out of the global layer and own their popout

### Changed
- Colour chips show the colour code alone; the name moves to the tooltip, and only when it says something the code does not. In real data the two are near-identical ("318" / "318"), so the `{code} — {name}` label every view built was duplicated text that overflowed narrow cells
- The MO progress bar on the sales-order table is itself the link to the MO. The code chip above it ate the column's width and truncated the code to noise ("PR-2026-08-00010-00…"); the code now lives in the hover and a multi-MO line carries its count on the steps line
- Classic buttons, tab tops and toolbar controls all take one shared `BUTTON_RADIUS`, and every classic button carries the same `XP_BTN` hover/press motion instead of hand-rolled mouse-enter state per call site

### Fixed
- Long variant chips clip to the sales-order table's Item column instead of pushing it wider
- The PR chip on the sales-order table is a shared `Chip`, so it pops out when clipped like every other badge — a hand-rolled span had no popout

## [0.7.0] - 2026-08-23

### Added
- Work orders list has a Setting tab alongside Beaming / Weaving / Dyeing. `Others` is now derived from the tab list itself instead of a second hardcoded set of centre types, so adding a tab can't leave a type counted on two tabs at once
- The Surat Jalan number can be typed in the print preview before printing. It overrides the shipment's delivery-note number on the printed sheet and the modal title only — nothing is written back to the shipment, so a one-off manual number doesn't rewrite the record

### Changed
- Mobile views wear the same classic chrome as the desktop app: blue-gradient window bar, a toolbar strip carrying the current page title, and a tab bar in the sidebar palette. The old navy bar over grey tabs belonged to no other screen in the app. Shared primitives live in `mobileTheme.tsx`, so the phone views stop re-inventing their panels and cards per screen
- Variant identity chips (size / shade / combo) take their colour from one `VARIANT_TONE` map and a shared `VariantChip`. Seven views were each re-colouring them, so the same shade read pink on the work-order list, slate on the netting plan and beige on the BOM list. Shade chips are now the neutral slate ones and size takes the pink — a shade often carries its own colour swatch, and a swatch sitting on a tinted fill reads as a colour clash rather than as the colour of the goods
- SO/PO/PR/MO/WO references hanging off a row render as `OriginChip` badges with one tone per document type, so several origins side by side stay tellable apart and a PR is the same purple on every page
- Every control in a classic page header takes the same rounded XP chrome; a generic `.btn-light` rule was squaring off only some of them

## [0.6.1] - 2026-08-23

### Changed
- Every small tinted badge — status chip, count pill, variant/colour/combo chip, qty chip, tag chip, permission chip, lot chip — takes its corner radius from one `CHIP_RADIUS` token and a shared `<Chip>` primitive. Seven modern radii and two classic ones were in use across ~60 chips, so two chips in the same table cell could render one square and one pill
- Sidebar labels drop the `(SO)`/`(PO)` abbreviations

### Fixed
- The production-run netting preview splits component rows per size the same way MO creation splits component MOs: a size-differentiated sub-BOM now gets one row per size (matched to the parent's size row by Size master, else by label), while an unsized or free sub-BOM still pools across every parent size. The preview was pooling all sizes into one component row, so it showed a different tree than the run it was previewing

## [0.6.0] - 2026-08-22

### Added
- Sales Orders list shows how far production has actually got on each line: a per-line work-order step column (`3/5 · DYEING`) next to the fulfilment bar, expandable to the individual steps with their work-center stage and status. Root MOs are pegged to a line the same way `qty_made` already was, so the two columns can never disagree, and several MOs answering one line pool their counts

### Changed
- Dispatch is one table instead of a Deck tab and a Shipments tab. The Deck tab was a picker wearing a list's clothes — un-staged pick lists and the shipments they became were the same work seen twice, and the loader was flipping tabs to reconstruct it. Both grains now share nine columns under one status chip bar (`On Deck` is a client-side pseudo-status), with deck rows marked by a left tick and closed off by a divider

### Fixed
- Sales-order table columns hold their pinned widths and the table scrolls horizontally, instead of the new MO-progress column squeezing every other column narrower

## [0.5.0] - 2026-08-21

### Added
- Weaving runs can be paused and resumed: a loom carries several work orders at once, and parking one no longer charges its idle days against that run's efficiency. Each pause is stored as an interval (`weaving_run_pauses`) with reason and actor, so the floor can answer "which day did this WO slip, and why"
- Mounted beams in the work-center monitor carry their own item column and identity chips (size / combo / shade), so a beam is identifiable without opening it
- The browser tab is named after the current page (`<page> · <app name>`), so several open Terras tabs stay tellable apart

### Changed
- A weaving run closes with the work it tracks: completing or cancelling its work order, closing its MO, or deleting the WO now stops the run instead of leaving it accruing elapsed days against work nobody is doing. `DELIVERED` deliberately does not close a run (planned qty met, order still open)
- App icons redesigned on the XP blue theme — hexagon outline with an inset cube depth facet behind the T — and all PWA/apple icon assets regenerated to match

### Fixed
- Sales-order fulfilment is measured in the item's stock UoM instead of the ordered yardage. Most finished goods stock in kg while the SO form authors yards, so an 11 kg dispatch against a 10,000 yd order read as 0.1% shipped and the order could never reach READY or SENT. Lines with no honest conversion report "unknown" rather than silently reading as satisfied
- Production Run quantities seed from the server-derived base UoM instead of the SO's yardage, matching the fulfilment fix above
- Production Runs and Manufacturing Orders fetch their lists on mount, so arriving via `router.push` no longer leaves the page stuck on a skeleton
- Added the standard `mobile-web-app-capable` meta tag alongside the apple-prefixed one, silencing the install warning on non-iOS browsers

## [0.4.0] - 2026-08-20

### Added
- Sales Orders list serves its Production Run chips inline from the server (new SO response fields + an index on `production_runs.sales_order_id`)
- List tables now keep their header row pinned while the body scrolls

### Changed
- One shared table vocabulary across every list route: sortable column headers (`SortableTh`), header/cell styling (`lvTh`/`lvTd`), zebra striping, empty-state row, code chips, checkboxes and picker rows, and the row-expand chevron (`ExpandToggle`/`ExpanderCell`)
- Bulk-select lists share one `useRowSelection` hook instead of per-page selection state
- Every domain status renders through `StatusChip`; every number through one formatting module where views declare precision once; every blank value as the same em-dash placeholder
- Expandable lists use one control-column order — checkbox, chevron, then code
- One page-fill and scroll-area convention for list routes, and the last hand-rolled toolbars moved onto shared `SearchField`/`ToolbarCount`
- List loading shows a shape-matched skeleton instead of a bare loading line
- Row chevron rotates on hover and multi-select checkboxes show a hover ring, instead of swapping glyphs/flat states

### Fixed
- Dates and date-input seeds render in the configured display timezone rather than the browser's
- Sales Orders sort server-side, so page 1 shows the real first rows
- Work Queue columns have locked widths and truncate long codes instead of overlapping

### Performance
- Sales Orders page no longer pulls a ~1.3 MB production-runs payload or primes idle pickers on load

## [0.3.1] - 2026-08-19

### Fixed
- Sales Orders page no longer pulls the full eager-loaded Manufacturing Order tree on first load — it never read that data (leftover from a shared fetch condition)
- Sales Orders page now resolves its BOM auto-match/size lookup via a new slim `GET /boms/lookup` (id/code/item/attributes/sizes only) instead of the full nested `/boms` payload (every BOM's materials + routing); full `/boms` still serves manufacturing/production-runs where the nested tree is needed for MRP

## [0.3.0] - 2026-08-19

### Added
- Server-side pagination for the remaining long lists: Sales Orders, Purchase Orders, dyeing and setting work-order tabs, Lab Dip Requests, Dye Recipes, Partners (customers/suppliers) and Stock On-Hand
- `GET /partners/lookup` and `GET /stock/balance/paginated`, so pages that scan the whole set (purchase-order printing, material availability) keep getting every row while the list views take a page window
- Print and CSV export on paginated lists now fetch every matching row rather than the page on screen

### Changed
- One page-window contract across the backend: `PageParams`/`PageWindow` in `core/pagination.py` replaces the `(page - 1) * size` arithmetic that was duplicated at 19 call sites; `skip`/`limit` stays accepted as a legacy alias
- One page-window contract on the frontend: `usePaginatedFetch`/`usePageState`/`useDebouncedSearch` replace ~19 hand-rolled copies, and add the stale-response race guard nearly all of them were missing
- Samples, Items, Manufacturing Orders, Production Runs, audit logs and the stock ledger now resolve their window through the shared dependency
- Lab dip list sorting moved server-side (`COALESCE(updated_at, created_at) DESC, id DESC`) so page 1 shows the newest requests

### Fixed
- Paginated lists snap back into range when the set shrinks under the current offset — deleting the last rows on a page no longer leaves an empty table with the pager reading "Page 5 / 4"
- Sales Orders no longer re-filters the server page against the un-debounced search box, which blanked the table for the length of each keystroke pause
- Paging or searching during an in-flight load is no longer swallowed by the fetch de-duplicator, which keyed on the route alone and so returned the previous page's request

## [0.2.0] - 2026-08-19

### Added
- Terras Systems module suite teaser on the login page (SCM, WMS, HRIS, PSA, PIM, CMS tiles) with hover-enlarge custom tooltip
- System status, version, and last-update time shown on the login page
- Colors (Variant) list pagination with shared Pager
- Create/print/import buttons moved from title bars into table toolbars across BOM, Sales Orders, and procurement/inventory/engineering views, for consistency

### Changed
- Rebranded "Teras" to "Terras" across UI, docs, and README
- Standardized library-page toolbar create buttons to the shared green ToolbarButton

### Fixed
- PDF approval/rejection attachments now render correctly in the lab dip view
- Hover-enlarged suite tile and tooltip no longer clip at the container edge
- Classic-theme logout button hover darkens instead of washing white
- CodeConfigModal now stacks above its parent create/edit panel
- Remaining toolbar button styling drift (StockOnHand green, LabDipRequest, dual-styled CSV export, Attributes button position)

## [0.1.0] - 2026-08-18

Baseline release. Commit history prior to this tag (1300+ commits) is not itemized here —
this tag marks the point CHANGELOG tracking starts. Full history remains in `git log`.
