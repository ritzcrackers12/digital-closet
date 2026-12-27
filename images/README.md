# images

Cleaned photos: square, white background, 1000 x 1000 JPG. `clean_images.py` makes them from `raw-images/`, and `closet.json` points at them.

To swap one for its plain cutout, run `python3 clean_images.py --cutout ITEM-NAME`. To have the AI redo it (costs again), use `--force`. You can also put any image here yourself; the app fits every shape into the same square.
