const fs = require('node:fs');
const path = require('node:path');
const { build, Platform, Arch } = require('electron-builder');
const root = path.resolve(__dirname, '..');
const bin = path.join(root, 'node_modules');
const packageConfig = require('../package.json').build;
packageConfig.directories = {
  ...packageConfig.directories,
  output: process.env.CRS_DIST_DIR || packageConfig.directories.output,
};
process.env.ELECTRON_BUILDER_7ZIP_PATH = require('7zip-bin').path7za;
process.env.ELECTRON_BUILDER_RCEDIT_PATH = path.join(bin, 'rcedit', 'bin');
for (const [key, name] of Object.entries({ NSIS: 'nsis-3.0.4.1', NSIS_RESOURCES: 'nsis-resources-3.4.1' })) {
  const dir = path.join(root, '.tools', name);
  if (fs.existsSync(dir)) process.env['ELECTRON_BUILDER_' + key + '_DIR'] = dir;
}
build({config:packageConfig,targets: Platform.WINDOWS.createTarget([process.argv[2] || 'nsis'], Arch.x64)})
  .catch(error => {console.error(error); process.exitCode = 1;});
