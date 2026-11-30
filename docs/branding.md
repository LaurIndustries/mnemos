# Mnemos brand assets

Use **Mnemos** in prose and `@laurindustries/mnemos` as the npm package name.
The supplied wordmark spells **MNEMOS**; keep its original geometry and proportions.

| Asset | Use |
| --- | --- |
| [Color wordmark](../src/web/mnemos-logo.svg) | Explorer header or other dark backgrounds |
| [SVG app mark](../src/web/mnemos-icon.svg) | Scalable favicon or compact brand placement |
| [32 px PNG app mark](../src/web/mnemos-icon-32.png) | Favicon fallback when SVG is unavailable |
| [README banner](assets/mnemos-readme.svg) | Wordmark on a fixed dark panel for both GitHub themes |
| [GitHub social preview](assets/mnemos-social-preview.png) | 1280 × 640 PNG for repository link previews |

To set the link preview on GitHub, open **Settings → Social preview → Edit**
and upload the PNG. GitHub does not provide a separate repository avatar.

The explorer serves its icons locally with the rest of its assets. The desktop
ICO and ICNS variants and extra raster sizes from the supplied archive are not
needed by the CLI, adapters, or browser UI and are not shipped.
