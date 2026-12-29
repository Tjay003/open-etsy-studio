# Demo video

60 s, 1920x1080, 30 fps, built with [HyperFrames](https://github.com/heygen-com/hyperframes) (HTML rendered to video). The finished file is `open-etsy-studio-demo.mp4`.

```bash
cd demo-video
npx hyperframes preview   # edit in the browser
npx hyperframes render    # write a new MP4 (needs FFmpeg)
```

- `index.html` holds the scene order, music and sound effects. Each scene is one file in `compositions/`.
- `compositions/wave.html` draws the sound wave from `assets/levels.js`, the measured spectrum of the music. Swap the track and that data has to be measured again.
- `SPEC.md` is the shot list.

## What is real and what is staged

- Every app and clipper screen is a capture of the running studio.
- The mug and all of its photos are 3D renders made for this film. They were imported through `studio_scene_import_and_scrub`, but Antigravity did not generate them. To show real output, replace the files in `assets/photos/` and recapture `assets/ui/s3.webp`, `e0.webp`, `e1.webp`, `cat2.webp` and `cat3.webp`.

## Credits

- Music: "Funkeriffic" by Kevin MacLeod, dedicated to the public domain (December 2016).
- Sound effects: Pixabay, via the HyperFrames `media-use` skill, under the Pixabay Content License.
- GSAP: standard license, https://gsap.com/standard-license
