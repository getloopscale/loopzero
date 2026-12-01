# Blobster design guide

`render-blobster.mjs <design.json> --out <file.svg>` turns a version 1 design into a 256x256 static SVG with `viewBox="-12 -18 144 144"`. The renderer draws the antennae, body, claws, forehead sheen and eyes itself; a design supplies the palette and five layers of shapes.

## Canvas and the fixed lobster

- Canvas: `x` from -12 to 132, `y` from -18 to 126. Keep every shape well inside it.
- Antennae, in the shell color, behind everything: `M46 14 Q38 4 31 7` and `M74 14 Q82 4 89 7`. A hat or sprout on the crown sits around `x` 46 to 74, `y` -6 to 14.
- Body, in `palette.shell`: `x` 16 to 104, `y` 8 to 104, centered on `x` 60, with feet at `x` 44 to 54 and 66 to 76 down to `y` 104.
- Left claw (the viewer's left), in `palette.claw`: `x` 0 to 28, `y` 37 to 67, grip near (18, 48).
- Right claw: `x` 92 to 120, `y` 37 to 67, grip near (102, 48).
- Forehead sheen: a faint white ellipse at (48, 28).
- Eyes, always drawn last: dark pupils of radius 5.5 at (45, 32) and (75, 32), with `palette.glint` highlights of radius 2.2 at (46.5, 30.5) and (76.5, 30.5). Do not cover `y` 24 to 40 across `x` 36 to 84, except with thin glasses frames in `accessory`.

## Layers, in paint order

All five keys are required strings; use `""` for a layer you do not need.

1. `back`: must be `""`. A Blobster has no background, so it reads on light and dark surfaces.
2. `left_prop`: drawn behind the left claw. Put the handle near (14 to 22, 44 to 56) and the visible head of the prop above (`y` 12 to 38) or outward (`x` -8 to 10), so the claw seems to hold it.
3. `right_prop`: drawn behind the right claw. Handle near (98 to 108, 44 to 56); head above or outward (`x` 110 to 128).
4. `shell_overlay`: drawn over the body and clipped to its outline. For jackets, aprons, collars, sashes and badges, below the eyes (`y` 44 to 98). Anything outside the body is cut off, so hats and headsets go in `accessory`.
5. `accessory`: drawn unclipped over the outfit, under the eyes. Small hats, visors, glasses frames, scarf tails or pins, kept small enough that the round body and the claws stay recognizable.

## Fields

```json
{
  "version": 1,
  "id": "radar-watch",
  "name": "Radar Watch",
  "description": "A cobalt-blue Blobster in a dispatch vest holding a signal dish.",
  "palette": { "shell": "#3b6ea8", "claw": "#285185", "glint": "#d9f2ff" },
  "layers": {
    "back": "",
    "left_prop": "",
    "right_prop": "<path d=\"M104 54 L110 30\" fill=\"none\" stroke=\"#526071\" stroke-width=\"3\" stroke-linecap=\"round\"/><circle cx=\"112\" cy=\"24\" r=\"9\" fill=\"#e2ecf5\" stroke=\"#526071\" stroke-width=\"2\"/>",
    "shell_overlay": "<path d=\"M20 52 Q60 62 100 52 L100 96 L20 96 Z\" fill=\"#1d2b3a\"/><path d=\"M34 55 L44 96 M86 55 L76 96\" fill=\"none\" stroke=\"#f5b742\" stroke-width=\"4\"/>",
    "accessory": ""
  }
}
```

- Only `version`, `id`, `name`, `description`, `palette` and `layers` are accepted at the top.
- `version` is `1`. `id` is 1 to 80 characters of lowercase words joined by hyphens. `name` is 1 to 120 characters, `description` 1 to 1000 (one sentence).
- `palette.shell`, `palette.claw` and `palette.glint` are `#RRGGBB` colors.
- Elements: `g`, `path`, `circle`, `ellipse`, `rect`, `line`, `polyline`, `polygon`; at most 128 elements and 12 levels of nesting per layer. No text, gradients, `defs`, `use`, images, styles, scripts, comments or entities.
- Attributes:
  - geometry: `x`, `y`, `x1`, `x2`, `y1`, `y2`, `cx`, `cy`, `r`, `rx`, `ry`, `width`, `height`, `d`, `points`;
  - paint: `fill` and `stroke` (`#RRGGBB` or `none` only), `opacity`, `fill-opacity`, `stroke-opacity` (0 to 1), `stroke-width`, `stroke-miterlimit`, `stroke-dashoffset`, `stroke-dasharray`, `stroke-linecap` (`butt`, `round`, `square`), `stroke-linejoin` (`miter`, `round`, `bevel`), `fill-rule` and `clip-rule` (`nonzero`, `evenodd`);
  - grouping: `class` (letters, digits, `_`, `-`, spaces) and `transform` (`translate`, `scale`, `rotate` only).
- Every number is finite and within -2000 to 2000.

## Fragments to start from

- An apron with a pocket (`shell_overlay`):

  ```xml
  <path d="M35 49 L46 49 L47 60 L73 60 L74 49 L85 49 L90 86 Q60 103 30 86 Z" fill="#f1e4c4"/>
  <path d="M49 69 H71 V83 Q60 88 49 83 Z" fill="#638d69"/>
  ```

- A microphone held in the right claw (`right_prop`):

  ```xml
  <path d="M106 32 L112 34 L106 56 Q105 58 103 57 Q101 56 102 54 Z" fill="#343747"/>
  <path d="M103 27 A7 7 0 1 1 117 27 A7 7 0 1 1 103 27 Z" fill="#666a80"/>
  <path d="M106 23 L114 25 M105 27 L113 29" fill="none" stroke="#e7e7f0" stroke-width="1.5" stroke-linecap="round"/>
  ```
