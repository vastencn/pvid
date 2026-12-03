# Batch baking galleries

Use Node.js 22 or newer and Edge or Chrome. The batch command uses V2’s own video import, baker, and SWM6 exporter in a headless browser.

In the gallery, choose an unused file from the **Source video** dropdown and click **Create gallery**. The app bakes the seven Style 1 clips and opens the new gallery when the run finishes.

```powershell
npm run bake:gallery -- vids/stacking.mp4 --style 1 --jobs 3
```

Both `headless.cjs` and `npm run bake:gallery` accept `--min-stagger-multiplier`, `--max-stagger-multiplier`, and `--blobs-multiplier`. Each defaults to `1`. For example, `--min-stagger-multiplier 0.5 --max-stagger-multiplier 1.25 --blobs-multiplier 0.75` scales the settings in each style. The baker rounds to whole steps and blobs, respects the editor’s limits, and keeps the maximum stagger at least as high as the minimum.

Style 1 contains seven profiles, 1A through 1G. Each stores the project’s bake and render settings, snapshot interval, playback timing, and priority modifiers. The baker maps priority weights and frame ranges onto the new clip. Hand-painted masks and frame paint stay with the original project. When a long clip would exceed 240 snapshots, the run increases its snapshot interval to fit.

A successful run stores its SWMs in `exports/<video name>/<gallery number>/` and its manifest in `galleries/<video name>/<gallery number>/gallery.json`. The video name comes from the original filename without its extension. Each run gets its own number so repeated bakes keep earlier outputs. Manual **Export SWM** files go directly into `exports/`. Open the gallery using [start-gallery.bat](../start-gallery.bat) and select the numbered gallery.

For galleries linked to a source in `vids`, set **Crop start** and **Crop end** in the source timeline and choose **Crop & rebake**. The server saves a separate MP4 in `vids` and bakes the same style packs into a new numbered gallery under the original video name, one profile at a time. To shorten a single baked clip, drag its end handle and choose **Crop end** or **Update file**. SWM6 writes a new terminal keyframe at the cut, so motion into that keyframe may differ slightly from the original. The trim keeps at least one frame.

Set the three **Bake multipliers** in the same source panel. **Crop & rebake** uses the existing source file when you leave the crop range at its full length. The new gallery records the multipliers and shows them when you reopen it.

To extract a single profile or create a new pack, use the original editable video projects as input.

```powershell
node scripts/bake-gallery.cjs export-profile path/to/project.swmp profile.json
node scripts/bake-gallery.cjs pack 2 path/to/first.swmp path/to/second.swmp
npm run bake:gallery -- path/to/video.mp4 --style 1 --style 2
```

The style packs and scripts are versioned. Videos, editable projects, comparison images, and baked gallery files live in the local workspace.
