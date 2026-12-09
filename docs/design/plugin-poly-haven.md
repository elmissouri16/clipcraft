# Poly Haven for ClipCraft

Install the plugin from **Settings → Plugins → Install**, then choose **Trust & activate**. It needs a ClipCraft build with 3D media-source support and uses the public Poly Haven API without an account or key.

Ask CraftAI to find an object and use it in a scene. For example, “Find a football from Poly Haven and make a three-second 3D close-up that slowly orbits it.” The agent can search by name, import the selected model, and use its verified animation names when available. Poly Haven model results show the provider, creator, license and source page.

The plugin imports the model's 1K glTF when available, or its 2K glTF, and embeds its PNG or JPEG textures and geometry into a single GLB. ClipCraft validates and records the result. Imported assets stay available when the provider is disabled. [Poly Haven API and terms](https://polyhaven.com/our-api)

Run this from the ClipCraft source checkout to package the plugin.

```sh
node scripts/plugin-package.cjs pack electron/bundled-media/poly-haven /tmp/poly-haven.clipcraft-plugin.tgz
```
