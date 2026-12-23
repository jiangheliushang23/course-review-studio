const fs=require('fs');
const path=require('path');
const dir=path.join(__dirname,'../src/renderer');
const icons=path.join(dir,'icons');
fs.mkdirSync(icons,{recursive:true});
const source=path.join(__dirname,'../node_modules/lucide-static');
const text=['index.html','renderer.js'].map(name=>fs.readFileSync(path.join(dir,name),'utf8')).join('\n');
const names=new Set([...text.matchAll(/data-icon="([a-z0-9-]+)"/g)].map(m=>m[1]).concat(['scan-text','book-open','route','file-code']));
const css=[];
for(const name of names){
  fs.copyFileSync(path.join(source,'icons',name+'.svg'),path.join(icons,name+'.svg'));
  css.push('i[data-icon="'+name+'"]{--icon:url("./icons/'+name+'.svg")}');
}
fs.copyFileSync(path.join(source,'LICENSE'),path.join(icons,'LICENSE'));
fs.writeFileSync(path.join(dir,'icons.css'),css.join('\n'));
