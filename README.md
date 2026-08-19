# vectionlabs.github.io

Site for **Vection Labs** — open-weight models for real engineering work.

Vanilla HTML, CSS and JavaScript. No build step, no dependencies, no framework.
Three WebGL scenes written as raw GLSL:

| canvas | scene |
|---|---|
| `shader-hero` | animated topographic isolines — the contour half of the mark, alive |
| `shader-signal` | particle lattice behind the context section |
| `shader-cta` | flow field |

Each canvas pauses when it scrolls offscreen and respects
`prefers-reduced-motion`. Type is Bricolage Grotesque and Fraunces;
JetBrains Mono appears only inside code.

## Local

```bash
python -m http.server 8321
```

## Deploy

Pushing to `main` publishes through GitHub Pages. `.nojekyll` is present so
files are served exactly as committed rather than run through Jekyll.

Every asset path is relative, so this works both as a user site
(`<user>.github.io`) and as a project site (`<user>.github.io/<repo>/`).
