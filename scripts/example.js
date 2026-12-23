const path=require('path');
const {renderReviewHtml}=require('../src/core/html');
const base=path.resolve('示例','通信原理');
const materials=['老师课件','平时作业','往年题示例'].map((name,i)=>({
  id:'m'+i,path:path.join(base,name+'.txt'),relativePath:name+'.txt',name:name+'.txt',extension:'.txt',
  categoryGuess:['courseware','homework','exam'][i]
}));
const questions=['信噪比为 20 dB，换算成线性功率比。','带宽为 1 kHz，线性信噪比为 3，求信道容量。','带宽为 3 kHz，信噪比为 10 dB。能否以 12 kbit/s 可靠传输？'].map((summary,i)=>({
  id:'q'+i,summary,questionLabel:i===2?'一.1':String(i+1),category:i===2?'exam':'homework',location:i===2?'一.1':'第 '+(i+1)+' 题',
  materialId:i===2?'m2':'m1',countable:true
}));
const topics=['信噪比换算','信道容量'].map((name,i)=>({
  id:'t'+i,name,priorityRank:i+1,level:'优先',
  masteryTarget:i?'由带宽和信噪比判断可靠传输上限':'能把 dB 值还原为功率比',
  priorityReason:i?'综合题要求计算容量后判断速率上限。':'先把功率比换对，才能代入容量公式。',
  teacherLocations:[{materialId:'m0',location:'第 '+(i+1)+' 节',status:'已核实'}],
  homeworkQuestions:['q'+i],examQuestions:['q2'],recommendedProblem:'q'+i
}));
const routes={
  t0:{read:'区分功率比和幅度比。',basic:'先算作业第 1 题。',integrated:'提取试卷一.1 中的信噪比。',selfCheck:'若为 0 dB，线性功率比是多少？',
    answer:'作业 1。$r=10^{20/10}=100$。\n试卷一.1。$r=10^{10/10}=10$。\n自查。$10^0=1$。',pitfall:'功率比用 10，等阻抗下的幅度比才用 20。'},
  t1:{read:'标出带宽单位和对数的底。',basic:'用作业第 2 题检查单位。',integrated:'试卷一.1，比较目标速率与容量。',selfCheck:'线性功率比固定时，带宽翻倍会怎样？',
    answer:'作业 2。$C=1000\\log_2(1+3)=2000$ bit/s。\n试卷一.1。$C=3000\\log_2(11)\\approx10378$ bit/s。12 kbit/s 超过这一上限，无法实现可靠传输。\n自查。容量也翻倍。',pitfall:'带宽要先从 kHz 换成 Hz。',convention:'采用带限加性白高斯噪声信道，$S/N$ 为线性功率比。'}
};
console.log(renderReviewHtml({courseName:'通信原理（自拟示例）',materials,questions,topics,routes},path.join(base,'output'),'通信原理示例.html'));
