const fs = require('node:fs');
const path = require('node:path');
const { build, Platform, Arch } = require('electron-builder');
const root = path.resolve(__dirname, '..');
const bin = path.join(root, 'node_modules');
const packageManifest = require('../package.json');
const packageConfig = packageManifest.build;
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
  .then(() => {
    if ((process.argv[2] || 'nsis') !== 'nsis') return;
    const setupName=packageConfig.win.artifactName
      .replaceAll('${productName}',packageManifest.productName)
      .replaceAll('${version}',packageManifest.version)
      .replaceAll('${ext}','exe');
    const manifestPath=path.resolve(root,packageConfig.directories.output,'latest.yml');
    if (!fs.existsSync(manifestPath)) return;
    const manifest=fs.readFileSync(manifestPath,'utf8');
    if (!/^\s+- url:/m.test(manifest) || !/^path:/m.test(manifest))
      throw new Error('无法校正 latest.yml 中的安装包文件名。');
    const corrected=manifest
      .replace(/^(\s+- url:\s*).+$/m,`$1${setupName}`)
      .replace(/^(path:\s*).+$/m,`$1${setupName}`);
    fs.writeFileSync(manifestPath,corrected,'utf8');
  })
  .catch(error => {console.error(error); process.exitCode = 1;});
