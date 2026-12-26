# Scene spec

One JSON object describes the cast, the set and the shots. Units are metres, Z is up, and unknown fields are rejected. Every enum value is listed here.

```json
{
  "title": "Rent Day",
  "location": "room",
  "lighting": "day",
  "style": "color",
  "aspect": "16:9",
  "characters": [
    { "id": "ana", "hair": "bun", "colors": { "top": "#d9a441" }, "on": "chair1" },
    { "id": "leo", "position": [1.6, 0.2], "facing": "ana", "pose": "talk" }
  ],
  "props": [
    { "id": "table1", "type": "table", "position": [-0.2, 0] },
    { "id": "chair1", "type": "chair", "position": [-1.2, 0], "facing": 0 }
  ],
  "shots": [
    { "description": "The whole room.", "framing": "wide", "seconds": 4 },
    {
      "description": "Leo pleads.",
      "dialogue": "It was one month.",
      "framing": "medium",
      "subjects": ["leo"]
    },
    { "description": "Ana, unmoved.", "framing": "over_shoulder", "subjects": ["leo", "ana"] },
    {
      "description": "He walks out.",
      "framing": "full",
      "subjects": ["leo"],
      "move": "follow",
      "blocking": { "leo": { "pose": "walk", "move_to": [4, -1] } }
    }
  ]
}
```

## Space

- `[0, 0]` is the middle of the scene. +X is right, +Y is away from the default camera. Keep the action within about 6 m of the centre; the hard limit is 40.
- `facing` is degrees counter-clockwise: 0 = right (+X), 90 = away (+Y), 180 = left, 270 = toward the default camera. It can also be the id of a character or prop to look at, which is usually better.
- People are about 0.5 m wide. Stand two people who are talking 1.2 to 2 m apart. A car is 1.8 x 4.3 m, a sofa 2.1 x 0.9, a bed 1.7 x 2.1, a table 1.5 x 0.85.
- Nothing stops objects overlapping, so check distances. Keep everything at least 1 m apart unless it should touch.

## Top level

| Field      | Values                                                                            |
| ---------- | --------------------------------------------------------------------------------- |
| `title`    | text                                                                              |
| `location` | street, alley, park, field, forest, desert, beach, rooftop, room, warehouse, void |
| `lighting` | day, golden_hour, overcast, night, neon, horror                                   |
| `style`    | color, clay (untextured), noir (black and white)                                  |
| `aspect`   | 16:9, 9:16, 1:1, 2.39:1                                                           |

The location brings its own scenery (buildings, trees, walls, street lamps), so `props` is only for things the story uses. On `street` the road runs along X between y = -5.7 and 5.7, with pavements beyond. In `park` a path runs along X. On `beach` the sea starts at y = 10. `room` and `warehouse` grow to fit the action.

## Characters (up to 8)

| Field        | Values                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`         | required, lower_snake_case, unique across characters and props                                                                                                                                                                       |
| `name`       | text                                                                                                                                                                                                                                 |
| `build`      | average, slim, large, child                                                                                                                                                                                                          |
| `hair`       | short, long, bun, bald, hat, hood                                                                                                                                                                                                    |
| `colors`     | `{ "skin", "hair", "top", "bottom" }`, hex. Give each person a distinct `top`: it is how they are told apart. For `hat`, `hair` colours the hat.                                                                                     |
| `position`   | `[x, y]`                                                                                                                                                                                                                             |
| `facing`     | degrees or an id                                                                                                                                                                                                                     |
| `pose`       | stand, talk, walk, run, sit, crouch, kneel, point, reach, arms_up, arms_crossed, slump, lie                                                                                                                                          |
| `on`, `seat` | sit on a prop: `on` is the id of a car, chair, sofa, bed or bench. Seats count from 0: car 4 (0 is the driver, 1 front passenger, 2 and 3 behind), sofa 3, bench 3, bed 2, chair 1. `"pose": "lie"` with `on` a bed lies down in it. |

Figures are stylised mannequins. They show who is where and what they are doing, not a likeness.

## Props (up to 40)

`id`, `type`, `position`, `facing` (degrees only), `scale`, `size` `[width, depth, height]`, `color`.

`type`: car, tree, lamp_post, lamp, table, chair, sofa, bed, bench, door, crate, barrel, rock, fence, building, screen, box, sphere, cylinder.

`size` applies to table, crate, fence, building, screen, box, sphere and cylinder. Stand in for anything else with a box, sphere or cylinder of the right size and colour. To put a prop on a table, give it a third coordinate: `[x, y, 0.74]`.

## Shots (1 to 12, at most 90 seconds in total)

| Field         | Values                                                                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description` | what we see, one short sentence                                                                                                                           |
| `dialogue`    | the line spoken, without quotation marks                                                                                                                  |
| `seconds`     | 1 to 15, default 3                                                                                                                                        |
| `framing`     | extreme_wide, wide, full, medium, close_up, extreme_close_up, over_shoulder, pov                                                                          |
| `subjects`    | ids to frame. Leave out to frame every character. `over_shoulder` and `pov` need exactly two: whose shoulder or eyes, then what they look at.             |
| `angle`       | eye, low, high, overhead, dutch                                                                                                                           |
| `move`        | static, push_in, pull_out, pan_left, pan_right, truck_left, truck_right, orbit, crane_up, follow                                                          |
| `azimuth`     | optional, -180 to 180. For one person: 0 is straight on to the face, 90 their left side, 180 behind. For two: how far to swing round from side-on.        |
| `lens`        | optional, 14 to 135 mm                                                                                                                                    |
| `blocking`    | what changes at the start of this shot, by id. Characters: `position`, `facing`, `pose`, `on`, `seat`, `move_to`. Props: `position`, `facing`, `move_to`. |

The camera places itself from `framing`, `subjects` and `angle`. It stays on one side of the action so screen direction holds, avoids obstructions and opens up any wall it is behind. Set `azimuth` or `lens` only for a specific effect.

**Blocking carries over.** After `"pose": "sit"` a character stays seated until a later shot changes it, and someone who moved starts the next shot where they stopped. To get someone up from a seat, give a `position` and a `pose`. `move_to` travels during the shot, so pair it with `walk` or `run`. A car takes its passengers with it.

The panel image is the middle of the shot, so something that travels is shown half way.

## Making a board that reads

1. Open wide so the space is clear, then move in.
2. Change framing or subject every shot. Do not repeat the same setup twice in a row.
3. One action per shot. If two things happen, use two shots.
4. Put the reaction after the line: speaker, then listener.
5. Save close-ups for the moment that matters.
