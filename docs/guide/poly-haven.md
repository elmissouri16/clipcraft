# Poly Haven 3D models

The Poly Haven plugin lets CraftAI search [Poly Haven](https://polyhaven.com)'s free CC0 3D models and use them in [3D scenes](graphics.md#3d-scenes). It uses the public Poly Haven API and needs no account or key.

> [!NOTE]
> Poly Haven ships in the source tree but is not installed automatically. Package it once, then install it like any other plugin.

## Install it

1. From the ClipCraft source checkout, package the plugin:

   ```sh
   node scripts/plugin-package.cjs pack electron/bundled-media/poly-haven /tmp/poly-haven.clipcraft-plugin.tgz
   ```

2. Open **Settings → Plugins → Installed**, choose **Install package** and select the archive.
3. Select **Poly Haven** in the list and choose **Trust & activate**.

## Use it

Ask CraftAI to find an object and use it in a scene:

> Find a football from Poly Haven and make a three-second 3D close-up that slowly orbits it.

The agent searches by name, imports the selected model, and uses its verified animation names when there are any. Results show the provider, creator, license and source page, and the credit is recorded with the project.

The plugin imports the model's 1K glTF when available, or its 2K glTF, and packs the geometry and PNG or JPEG textures into a single GLB. ClipCraft validates and records the result. Imported models stay in the project when the plugin is disabled or removed. [Poly Haven API and terms](https://polyhaven.com/our-api)
