---
name: generate-figures
description: Make or update the little walking traveller figures of a fernscout-mini trip (figures/*.json, the same files fernscout.ch writes) and choose which figures walk on a trip or on the whole blog. Use when somebody says "draw us as figures", "add Anna to the trip figures", "new trip, same figures as last time", "the figure has the wrong hair", or after a new trip is created.
---

# generate-figures

A figure is how one person is drawn as a walking traveller on the map and the trip header. The files are the
same as on fernscout.ch, so figures copied over from there keep working and new ones look the same:

| File | What |
|---|---|
| `figures/<id>.json` | one figure: `id`, `name`, `person` (e-mail), then appearance fields, fixed key order, 2-space indent |
| `trips/<trip>/trip.json` → `"figures"` | `{"mode": "custom", "figures": [ids in walking order]}`, `{"mode": "journal"}` or `{"mode": "off"}` |
| `config.json` → `"figures"` | the blog's default set: `{"mode": "set", "figures": [...]}` or `{"mode": "off"}` |

The tool is `skills/generate-figures/figures.py` (Python 3, standard library only). It is a port of fernscout's
`lib/figures.ts`, `lib/figures/creator.ts` and the figure vocabulary; `test_figures.py` holds the expected values
fernscout's own code produced.

## Rules

- **Ask, never guess, how somebody looks.** Use what the person says, or what you see in a photo they point you at
  (only skin, hair colour, hair style, eyes, shirt colour, glasses or hat from a photo, the same limit fernscout has).
  Never propose `build` or `age` from a photo. An axis nobody answered stays out of the file (the renderer's default).
- **Starting points are a shortcut, not a label.** `--preset european` fills five fields and the word `european`
  is never written anywhere. Say so when you offer one: "shall I start from this one and change the hair?"
- **Names.** A trip figure is named `"<first name> — <trip title>"` (e.g. `Anna — Sommer 2026`) and its id comes
  from that name (`anna-sommer-2026`), exactly like the fernscout studio. A blog-wide figure is just the first name.
- At most 10 figures per trip. Never overwrite a figure silently: the tool refuses without `--replace`, and
  `delete` refuses while a trip or `config.json` still uses the figure.
- `person` is the e-mail from the trip's `people`. It stays on the laptop and on the server; the site never shows it.

## Steps

1. See what is there: `python3 skills/generate-figures/figures.py list --content <folder>`
   (every figure, which trips use it, every trip's answer, the blog default).
2. Show the choices: `figures.py vocab` (colour words, hair styles, outfits, accessories, starting points). Offer
   words, not hex codes; a `#hex` is fine when the person wants to be exact.
3. Ask each traveller (or read their answer from the note): hair style and colour, skin, eyes, shirt, outfit,
   accessories. Keep it to one short round of questions.
4. Write a spec file (in a scratch folder, not in the content folder), one object per traveller, in walking order:

   ```json
   [
     {"for": "anna@example.com", "name": "Anna", "preset": "mediterranean", "outfit": "dress", "accessories": ["sunglasses"]},
     {"for": "Béla", "name": "Béla", "hairStyle": "short", "hair": "grey", "skin": "light", "shirt": "teal"}
   ]
   ```
   `for` finds the person in the trip's `people` (e-mail, name or nickname) and fills `person`.
5. Dry run, then write:
   `figures.py build-trip --content <folder> <trip> --spec spec.json --dry-run`, then the same without `--dry-run`.
   Add `--journal` when these should also be the blog's default figures. Same figures as an earlier trip: no new
   files, just `figures.py trip --content <folder> <trip> --mode custom --figures anna,bela`.
6. Check: `figures.py check --content <folder>` (exit 0 = every file valid, in fernscout's format, every
   reference has a file). Then look at it in the preview (skill `mini-preview`) and sync (skill `mini-sync`).

One figure by hand: `figures.py new --content <folder> --trip <trip> --for anna@example.com --name Anna --preset
european --set hair=red --set accessories=glasses,hat`.

## Worked example (example/)

Run on a copy so the repo stays clean, or on `example/content` itself to update the demo:

```console
$ cat > /tmp/spec.json <<'EOF'
[{"for": "Test", "name": "Test", "preset": "mediterranean", "outfit": "shorts", "accessories": ["cap", "camera"]}]
EOF
$ python3 skills/generate-figures/figures.py build-trip --content example/content beispielreise-2026 --spec /tmp/spec.json
created: figures/test-beispielreise.json
trip.json figures: {"mode": "custom", "figures": ["test-beispielreise"]}
$ cat example/content/figures/test-beispielreise.json
{
  "id": "test-beispielreise",
  "name": "Test — Beispielreise",
  "hairStyle": "curly",
  "outfit": "shorts",
  "skin": "light-medium",
  "hair": "dark-brown",
  "eyes": "hazel",
  "shirt": "rust",
  "accessories": [
    "cap",
    "camera"
  ]
}
$ python3 skills/generate-figures/figures.py check --content example/content
ok   test-beispielreise.json
```

The result is committed in `example/content/figures/`.

## Same as fernscout (checked 29 Nov 2026)

On a local copy of one real trip (two travellers) the tool rebuilt both figure files byte for byte
the same as fernscout.ch has them, and wrote the same `trip.json` and `config.json` figures answers. All ten real
figure files pass `check` unchanged. The real files were only read and were not committed.

Tests: `skills/run-tests.sh`.
