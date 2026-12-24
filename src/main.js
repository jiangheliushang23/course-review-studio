const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const profiles = require('./core/profiles');
const { modelCatalog } = require('./core/llm');
const { labels, formats, budgets } = require('./core/thinking');
const { STAGES, loadState, runAll, runStage } = require('./core/pipeline');
const { renderTabletHtml } = require('./core/html');
const { summarizeCheckpoints } = require('./core/checkpoints');

let mainWindow;
let task;
function projectInfo(outputDir) {
  const state=loadState(outputDir);
  if (!state || state.version!==2) return null;
  const {sourcePaths, categories, courseName, stages, modelSelections, outputPath}=state;
  const counts = { questions:state.questions.length, topics:state.topics.length, notes:state.notes.length };
  return {sourcePaths, categories, courseName, stages, modelSelections, checkpoints:summarizeCheckpoints(state.checkpoints), counts, outputDir,
    outputPath:outputPath && path.dirname(outputPath)===outputDir && fs.existsSync(outputPath)?outputPath:''};
}
async function run(event,input,all) {
  if (task) throw new Error('上一次运行还未结束。');
  task=new AbortController();
  const args={...input,app,safeStorage,signal:task.signal};
  const progress=p=>{if (!event.sender.isDestroyed()) event.sender.send('pipeline:progress',p);};
  try {
    if (all) await runAll(args,progress);
    else await runStage(args,input.stageId,progress);
    return projectInfo(args.outputDir);
  } catch(e) {
    if (task.signal.aborted) throw new Error('已停止。已完成的阶段可以继续使用。');
    throw e;
  } finally { task=null; }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1250,
    height: 850,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  mainWindow.webContents.on('will-navigate',e=>e.preventDefault());
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function profileView() {
  return profiles.listProfiles(app);
}

function registerIpc() {
  ipcMain.handle('app:info', async () => ({
    version: app.getVersion(),
    userData: app.getPath('userData'),
    defaultOutputDir: path.join(app.getPath('documents'), 'Course Review Studio'),
    safeStorage: await safeStorage.isAsyncEncryptionAvailable(),
    stages: STAGES,
    thinking: { labels, formats, budgets },
  }));

  ipcMain.handle('profiles:list', () => profileView());
  ipcMain.handle('profiles:save', async (_event, input) => {
    const saved = await profiles.saveProfile(app, safeStorage, input || {});
    return { profile: saved, profiles: profileView() };
  });
  ipcMain.handle('profiles:delete', (_event, id) => {
    profiles.deleteProfile(app, id);
    return profileView();
  });

  ipcMain.handle('models:list', async (_event, input) => {
    let baseUrl = input?.baseUrl;
    let apiKey = input?.apiKey;
    if (input?.profileId) {
      const profile = profiles.getProfile(app, input.profileId);
      baseUrl = profile.baseUrl;
      apiKey = await profiles.getApiKey(app, safeStorage, input.profileId);
    }
    const {models,declaredEfforts} = await modelCatalog({ baseUrl, apiKey });
    if (input?.profileId) {
      const profile = profiles.getProfile(app, input.profileId);
      const saved = await profiles.saveProfile(app, safeStorage, { id:profile.id, name:profile.name, baseUrl, models, declaredEfforts, apiKey:'' });
      return { models, profile: saved, profiles: profileView() };
    }
    return { models };
  });

  ipcMain.handle('dialog:pickSources', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择课程资料',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '课程资料', extensions: ['pdf', 'ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'csv', 'txt', 'md', 'jpg', 'jpeg', 'png', 'webp', 'zip'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:pickFolder', async (_event, title = '选择资料文件夹') => {
    const result = await dialog.showOpenDialog(mainWindow, { title, properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('project:loadState', (_event, outputDir) => {
    if (!outputDir || !fs.existsSync(outputDir)) return null;
    return projectInfo(outputDir);
  });

  ipcMain.handle('pipeline:runAll', (event,input)=>run(event,input,true));
  ipcMain.handle('pipeline:runStage', (event,input)=>run(event,input,false));
  ipcMain.handle('pipeline:stop', ()=>task?.abort());
  ipcMain.handle('project:defaults', (_event,source)=>{
    const web=/^https?:/i.test(source);
    const dir=web?app.getPath('documents'):fs.statSync(source).isDirectory()?source:path.dirname(source);
    const name=web?new URL(source).hostname:path.basename(dir);
    return {outputDir:web?path.join(dir,'Course Review Studio',name):path.join(dir,'output'),courseName:name};
  });

  ipcMain.handle('shell:openPath', async (_event, targetPath) => {
    if (!targetPath || !path.isAbsolute(targetPath) || path.extname(targetPath).toLowerCase()!=='.html' || !fs.existsSync(targetPath)) return '没有可打开的路径。';
    return shell.openPath(targetPath);
  });

  ipcMain.handle('html:exportTablet', async (_event, sourcePath) => {
    if (!sourcePath || !path.isAbsolute(sourcePath) || path.extname(sourcePath).toLowerCase()!=='.html' || !fs.existsSync(sourcePath)) {
      throw new Error('请先生成普通 HTML 复习指南。');
    }
    const outputDir=path.dirname(sourcePath);
    const state=loadState(outputDir);
    if (!state || state.version!==2 || path.resolve(state.outputPath||'')!==path.resolve(sourcePath) || !state.stages?.html) {
      throw new Error('项目记录与 HTML 不匹配，请重新生成普通 HTML 后再导出。');
    }
    return renderTabletHtml(state,outputDir,(state.courseName||'课程')+'平板离线版.html');
  });
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
