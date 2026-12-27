# Digital closet

What I own, what's in Prague, and what I'm taking on a trip. Plain HTML, CSS and JavaScript with no build step.

## Try it on your computer

    python3 -m http.server

Open http://localhost:8000. Opening `index.html` by double-clicking won't work, because browsers block it from reading `closet.json`.

## Deploy on GitHub Pages

1. On github.com, create a new repository, for example `closet`. Leave "Add a README" off. On the free plan Pages needs a **public** repo, so anyone with the link can see the photos.
2. In Terminal, inside this folder:

       git init
       git add .
       git commit -m "Digital closet"
       git branch -M main
       git remote add origin https://github.com/YOUR-USERNAME/closet.git
       git push -u origin main

3. In the repo: **Settings > Pages**. Under "Build and deployment" choose **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
4. After a minute or two it's live at `https://YOUR-USERNAME.github.io/closet/`.
5. On your phone, open that address and use Share > **Add to Home Screen**. From then on use only that icon: on iPhone, Safari and the Home Screen app keep separate saved data.

## Check in and check out

Everything starts in Prague. Each piece has four buttons:

| Button | Meaning |
|---|---|
| Prague | In Prague with me (the default) |
| Trip | I'm taking it on my trip. Tap again to take it off |
| Home | Left at home |
| Wash | Needs washing. This is a marker on top of the location, so a dirty shirt in Prague still counts as in Prague |

The four numbers at the top of Closet show how many pieces are in each place. Tap one to see only those.

## Who can edit

Visitors see a view-only closet. Tap **Edit** in the corner and enter the password to turn on editing; that device stays unlocked until you tap **Lock**. The buttons, trips and backups described here only show while editing is on.

To set or change the password, run `python3 set_password.py`, then commit `owner.json`. Use a password you don't use anywhere else: only a scrambled version is published, but it's public, and a weak one could be guessed. If someone did get in, they could only change their own copy, never yours.

After changing `app.js` or `styles.css`, change the `?v=` value after its name in `index.html` so phones load the new version right away.

## Trips

1. Tap **Trip** on every piece you're taking. There's nothing to fill in.
2. In the **Trip** tab, set the date you leave, if you want one.
3. When you pack up, tick each piece as it goes in the bag. **Uncheck all** starts the check over, for example for the way back.
4. Tap **Back in Prague** to end the trip. If anything isn't ticked, it shows you what's missing first. Everything then goes back to where it was.

Past trips stay at the bottom of the Trip tab. Open one and tap **Take these again** to pack the same clothes.

## Add an item

**In the repo (clean photo):**

1. Put the photo in `raw-images/`. A name like `white-sneakers.HEIC` becomes `images/white-sneakers.jpg`.
2. Run `python3 clean_images.py`.
3. Add one entry to `items` in `closet.json`, with a comma between entries:

       {"id": "white-sneakers", "name": "White Sneakers", "category": "shoes", "color": "white", "image": "images/white-sneakers.jpg", "status": "prague", "notes": ""}

4. Commit and push.

Categories: tops, sweaters, bottoms, outerwear, shoes, accessories. Each `id` must be unique. Don't change an `id` later, because your saved statuses are tied to it.

**On your phone:** tap **Add item** and choose a photo. It's fitted to a white square, but the background isn't removed, and the item stays on that device until you export it.

Background removal in the browser was left out on purpose. It needs a large model download on the phone, and the same type of model failed on about half of these photos when tested on its own.

## Clean photos

Each raw photo is cropped, redrawn by an AI model on Replicate as a smooth flat-lay, cleaned up, and saved as a white square in `images/`. Your originals in `raw-images/` are never changed.

**One-time setup**

    pip3 install uv
    uv venv --python 3.12 ~/closet-env312
    uv pip install --python ~/closet-env312/bin/python "rembg[cpu]" pillow pillow-heif requests

This uses its own copy of Python 3.12, because one package doesn't support the newest Python yet. Wherever these notes say `python3 clean_images.py`, use `~/closet-env312/bin/python clean_images.py`.

Then add your token. Get it at https://replicate.com/account/api-tokens. The file is called `.env` and sits next to `clean_images.py`. Finder hides it, so open it from Terminal inside this folder:

    open -e .env

Paste the token right after the `=`, with no spaces, and save:

    REPLICATE_API_TOKEN=r8_your_token_here

Git ignores `.env`, so it never reaches GitHub. If the file is missing, create it with that one line.

**Run it**

    python3 clean_images.py --dry-run     # list and cost, sends nothing
    python3 clean_images.py --limit 5     # test on 5
    python3 clean_images.py               # everything that's left

Finished photos are skipped, so re-running costs nothing. If a run is interrupted, run it again within the hour: photos already sent are collected instead of paid for twice.

**Check the results**

Open the contact sheets in `qa/`: original on the left, result on the right. A red frame means the shape or the colors moved. The script can't read logos or text, so compare those yourself. For anything the AI got wrong:

    python3 clean_images.py --cutout oba-mao-tee stfu-tee    # use the plain cutout, free
    python3 clean_images.py --use-ai oba-mao-tee             # change your mind, free
    python3 clean_images.py --force oba-mao-tee              # ask the AI again, costs again

**Switch models**

The script uses Flux (`MODEL` at the top) for plain pieces. The 24 pieces with graphics, logos or detailed patterns have `"model": "google/nano-banana-pro"` in `photo-settings.json`, which overrides it. `--limit` does the Flux ones first.

Change `MODEL` at the top of `clean_images.py`. Results are kept per model, so switching regenerates (and charges for) everything, and switching back is free. To try the other model on one item, add `"model": "black-forest-labs/flux-kontext-pro"` to its entry in `photo-settings.json`.

| Model | Per image | 38 photos |
|---|---|---|
| google/nano-banana-pro | $0.15 | $5.70 |
| black-forest-labs/flux-kontext-pro | $0.04 | $1.52 |

Prices are from replicate.com on December 27, 2026.

**Good to know**

- The first cleanup downloads two free models, about 550 MB, and needs roughly 4 GB of free memory.
- If a sleeve is cut off in the photo, the AI makes up the missing part.
- To steer one item, add a `"note"` to its entry in `photo-settings.json`; it's added to the prompt. The eagle jorts have one, because the prompt asks for a front view and that photo shows the back.
- `regenerated/`, `cutouts/` and `qa/` are working folders that git ignores. Keep `regenerated/`: deleting it means paying again.
- For new photos, use a plain surface that contrasts with the garment, with nothing else nearby. If there's clutter, add the garment's `box` to `photo-settings.json`.

## Backup and moving devices

Changes save in the browser you make them in. Phone and laptop don't sync. Under **Backup**:

- **Export backup** downloads everything, including photos added in the app. **Import backup** loads it on another device and replaces what's there.
- **Copy state as JSON** copies a full `closet.json`. Paste it over the one in the repo and commit. If you added photos in the app, also download them there and put them in `images/`.
- **Discard my changes and use closet.json** makes this device match the repo. New items you add to `closet.json` show up without this; changed statuses and trips don't, because the device's own version wins.

Export a backup before each trip.
