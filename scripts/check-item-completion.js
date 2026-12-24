'use strict';
const assert=require('assert/strict');
const {createCompletion}=require('../miniprogram/utils/item-completion');
(async()=>{
  let owner='a',refresh=0;
  const page={data:{},setData(p){Object.assign(this.data,p);},refresh(){refresh++;}};
  const calls=[];
  const send=(action,data)=>new Promise((resolve,reject)=>calls.push({action,data,resolve,reject}));
  const flow=createCompletion(page,()=>owner,send);
  const result=n=>({revision:n,completionId:'c'+n,undoUntil:new Date(Date.now()+3000).toISOString()});
  const a=flow.complete('1'),b=flow.complete('2');
  await flow.complete('1');
  assert.equal(calls.length,2);
  calls[1].resolve(result(2));await b;
  calls[0].resolve(result(1));await a;
  assert.equal(page.data.undoTaskId,'2');
  const restore=flow.undo();
  assert.equal(calls[2].data.completionId,'c2');
  flow.accept({...result(3),taskId:'3'});
  calls[2].resolve({});await restore;
  assert.equal(page.data.undoTaskId,'3');
  flow.leave();
  assert.equal(calls[3].action,'confirmCompletion');
  const slow=flow.complete('4');flow.leave();
  calls[4].resolve(result(4));await slow;
  assert.equal(calls[5].data.completionId,'c4');
  assert(!page.data.undoVisible);
  flow.accept({...result(5),taskId:'5',undoUntil:new Date(0).toISOString()});
  assert(!page.data.undoVisible);
  const old=flow.complete('6'),before=refresh;
  owner='b';flow.reset();calls[6].resolve(result(6));await old;
  assert.equal(refresh,before);
  assert(!page.data.undoVisible);

  global.wx={showToast(){}};
  const shown=[{_id:'optimistic',content:'滑动后立即消失'}];
  let rejectSend;
  const page2={
    data:{items:shown,completing:{}},
    setData(patch){Object.assign(this.data,patch);},
    refresh(){},
    _removeForCompletion(id){
      const index=this.data.items.findIndex(item=>item._id===id);
      if(index<0)return null;
      const snapshot={taskId:id,item:this.data.items[index],index};
      this.setData({items:this.data.items.filter(item=>item._id!==id)});
      return snapshot;
    },
    _restoreCompletedItem(snapshot){
      const next=this.data.items.slice();
      next.splice(snapshot.index,0,snapshot.item);
      this.setData({items:next});
    }
  };
  const flow2=createCompletion(page2,()=>'owner',()=>new Promise((resolve,reject)=>{rejectSend=reject;}));
  const waiting=flow2.complete('optimistic');
  assert.equal(page2.data.items.length,0,'接口未返回时已从列表移除');
  rejectSend(Object.assign(new Error('offline'),{code:'INTERNAL',retryable:true}));
  await waiting;
  assert.equal(page2.data.items[0]._id,'optimistic','失败后原位恢复');
  console.log('item-completion passed');
})();
