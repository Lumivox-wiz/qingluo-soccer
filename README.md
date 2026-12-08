# Starfruit Derby

A floodlit 5-a-side soccer game for the desktop browser: lead the Azure
Comets against the Crimson Foxes in a complete match with two halves,
kick-offs, throw-ins, corners, goal kicks, a scoreboard and a clock.
Original teams, art and sounds; no assets and no network requests.

## Play

Open `game/index.html` in a desktop browser, or serve the folder:

```sh
node serve.ts
# then open http://localhost:8080
```

Controls: WASD / arrow keys move, Shift sprints, J or Space passes
(click a teammate's area to pass there), hold K to charge a shot and
release to fire (mouse aims), L tackles or switches player, P pauses,
M toggles sound.

## Hand in

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

This copies `game/` and `screenshots/` to `out/` and writes
`out/dossier.json` using `vendor/makefun-game.ts`.

## License

MIT — see `LICENSE`.
