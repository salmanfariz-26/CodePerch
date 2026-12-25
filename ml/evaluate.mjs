import '../docs/pairs.js'
import '../docs/model.js'
import '../docs/engine.js'
// Independent parameter families, two orders per row. Include weak naming
// where a model should generally abstain, even when that costs recall.
const cases = `city country city country
red green color.red color.green
alpha beta alpha beta
owner repo githubOwner githubRepo
latitude longitude lat lng
sender receiver sender receiver
day month selected_day selected_month
street zipCode home.street home.zipCode
length breadth len breadth
scale rotation imageScale imageRotation
prefix suffix prefix suffix
low high lowValue highValue
fontSize lineHeight settings.fontSize settings.lineHeight
productCode batchCode product_code batch_code
inputFile outputFile job.inputFile job.outputFile
foreground background theme.foreground theme.background
firstName lastName profile.firstName profile.lastName
duration delay duration delay
client server client server
rent deposit monthlyRent securityDeposit
model view model view
mode flags mode flags
size weight sizeKg weightKg
category tag selectedCategory tag
host port ipNumber port
team captain team captain
rate hours hourlyRate workedHours
dx dy horizontal vertical
numerator denominator a b
label description title subtitle`.split('\n')
let tp=0,tn=0,fp=0,fn=0
for(const [i,row] of cases.entries()){
  const [a,b,x,y]=row.split(' ')
  const def=i%2?'def demo('+a+', '+b+'):\n    pass':'function demo('+a+', '+b+') {}'
  for(const reversed of [false,true]){
    const code=def+'\ndemo('+(reversed?y+', '+x:x+', '+y)+')'
    const hit=PerchEngine.machine(code.split('\n'),i%2?'py':'js').length>0
    if(reversed)hit?tp++:fn++
    else hit?fp++:tn++
    if(hit!==reversed) console.log(hit?'False positive':'Missed',row)
  }
}
console.log({tp,tn,fp,fn,precision:tp/(tp+fp),recall:tp/(tp+fn)})
// --check (CI): fail on any false alarm, or if fewer swaps are caught than the 3.3 model catches (19 of 30).
if(process.argv.includes('--check') && (fp>0 || tp<19)){console.error('Regression: '+fp+' false alarms, '+tp+' of 30 swaps caught (expected 0 and at least 19).');process.exit(1)}
