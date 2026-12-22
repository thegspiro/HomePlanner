# Your House on the Map (the House Pack)

The Marauder's Map draws one particular house. This repo ships a **sample
house**. Your real floorplan is private: it lives in a gitignored folder on
your server and is laid over the sample only **inside the Docker build**, so it
never reaches GitHub.

## Most homes do not need a pack

The Keeper's Desk, under *The Map*, can take a picture of each floor, with no files to edit and no
rebuild:

1. **Add your floor plan.** One PNG, JPG or WebP for each floor. A photo of a
   drawing works. The Map draws it in brown ink on the parchment, and keeps your
   picture too.
2. **Box each room.** Drag a box across it, name it, and pick its Home Assistant
   area. That area's devices start in the room.
3. **Place your devices.** Drag each one to its real spot.

The pictures and rooms live in the database and the media folder, never in the
repository, and they are part of `bun run export`. While any floor has a picture,
the Map uses your rooms and leaves out the packed house. Remove the last picture
and the packed house comes back. Devices you moved into your own rooms then wait
for a new spot.

Use a house pack when you want hand-drawn art: a separate drawing for each room,
walls that are inked stroke by stroke on the wall, furniture and scribbles.

## What a house pack is

These files, and only these, describe a house:

| File | What it holds |
|---|---|
| `server/modules/map/house.ts` | Room names and order, spell areas, Home Assistant area → room map, motion-sensor → room maps (dogs, people), the dogs' den room, the children's rooms, camera spots, label hints, handwritten scribbles |
| `server/modules/map/plan.ts` | Geometry on a 1067×1067 canvas: room polygons and centres, openings (doors), furniture |
| `client/src/wall/map/plan-ink.ts` | The wall Map's ink strokes, drawn one by one |
| `client/public/map/**` | Floor images (`flat-f*.webp`, `ink-f*.webp`, `plan-still-f*.svg`, `plan/`), one SVG per room in `plan/rooms/<id>.svg` |

Everything else in the Map is logic and reads the pack.

## Where your pack lives

`local/overlay/` mirrors the repo's paths. Only the files you change need to be
there:

```
local/overlay/
  server/modules/map/house.ts
  server/modules/map/plan.ts
  client/src/wall/map/plan-ink.ts
  client/public/map/flat-f1.webp
  client/public/map/plan/rooms/kitchen.svg
  ...
```

`local/` is in `.gitignore`. Keep it only on the server that builds the image,
or in a private backup.

## Building with your pack (Unraid / any Docker host)

On the box that runs `docker compose`, from the repo checkout:

```sh
# put your pack in place (once, and whenever the map changes)
mkdir -p local/overlay
cp -R /path/to/your/house-pack/. local/overlay/

docker compose build      # lays local/overlay over the repo, checks it, builds
docker compose up -d
```

The build runs `bun tools/verify-custom.ts --no-tsc` right after laying the
overlay. If the pack names a room, furniture or opening that its plan does not
have, or gives a camera the wrong floor, **the build stops and names the
line**, and the running container is left as it was.

Without `local/overlay/`, the image is built with the sample house.

## Changing the map later

Edit the files in `local/overlay/`, then run `docker compose build && docker compose up -d`
again. The map is part of the image, so a rebuild is what applies a change.
Your data in the `burrow-data` volume is untouched.
