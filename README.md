# GO-DRIVE (Prototype)

A driving simulation prototype based on React and Leaflet.

This project aims to experiment with driving visuals using HUD and camera transformations while navigating along real-world road networks via OSRM paths.

## Tech Stack

- React 19
- Vite 7
- Leaflet
- Tailwind CSS 4
- Lucide React

## Run

```bash
pnpm install
pnpm dev
```

## Build

```bash
pnpm build
pnpm preview
```

## Project Structure

- `src/App.jsx`: Main simulation logic (UI, routing, animation)
- `src/main.jsx`: App entry point
- `src/index.css`: Global styles

## Current Features

- City selection (Toronto / Manhattan)
- Start/End address input with Nominatim geocoding
- Path generation based on OSRM
- Movement simulation using `requestAnimationFrame`
- Basic HUD (Speed / Heading / Street Name / Turn Info)
- Short/Long modes and manual acceleration/deceleration buttons

## Notes

- This repository is in the prototype stage.
- There are inherent limitations in achieving full 3D driving video quality due to Leaflet's rendering characteristics.
- The primary goal is to experiment with driving UI and camera direction, not to build a finished product.

## License

Private project.
