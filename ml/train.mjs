// Train a logistic classifier with batch gradient descent and L2 regularization.
// Each authored row means "parameter A, parameter B, intended value A, intended value B".
import {readFileSync, writeFileSync} from 'node:fs'
import '../docs/pairs.js'
const {features} = globalThis.PerchPairs
const data = []
const read = name => readFileSync(new URL(name, import.meta.url),'utf8').trim().split('\n')
for (const row of read('training.txt')) {
  const [a,b,x,y] = row.split(' ')
  for (const [p,q,r,s] of [[a,b,x,y],[b,a,y,x]]) {
    data.push([[p,q,r,s],0], [[p,q,s,r],1], [[p,q,r,r],0])
    // Uninformative values should not trigger suggestions.
    data.push([[p,q,s,'valueFromCache'],0], [[p,q,'valueFromCache',r],0], [[p,q,'leftResult','rightResult'],0])
  }
}
const weights = Array(10).fill(0)
const matrix = data.map(([row,y]) => [features(row), y])
for (let epoch=0;epoch<1800;epoch++) {
  const grad = weights.map((w,i) => i ? w*0.001 : 0)
  for (const [f,label] of matrix) {
    const z = weights.reduce((s,w,i)=>s+w*f[i],0)
    const error = (1/(1+Math.exp(-z)) - label)/matrix.length
    f.forEach((v,i)=>grad[i]+=error*v)
  }
  weights.forEach((w,i)=>weights[i]=w-grad[i])
}
const model = {weights:weights.map(x=>+x.toFixed(7)),threshold:0.83}
const file = 'globalThis.PerchModel = '+JSON.stringify(model)+'\n'
const output = new URL('../docs/model.js',import.meta.url)
if (process.argv.includes('--check')) {
  if(readFileSync(output,'utf8') !== file) throw new Error('Retrain model')
} else writeFileSync(output,file)
console.log(data.length,'examples including augmentations.', model)
