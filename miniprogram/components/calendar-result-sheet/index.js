'use strict';
const {createPhoneCalendar,AUTO_CLOSE_MS,allRowsAdded} = require('../../utils/phone-calendar');
const {plannedLabel} = require('../../utils/scene-layout');

Component({
  options:{styleIsolation:'apply-shared'},
  properties:{visible:Boolean,candidates:{type:Array,value:[]},uid:{type:String,value:''}},
  data:{rows:[],supported:true,inFlight:false},
  lifetimes:{attached(){this._calendar=createPhoneCalendar();},detached(){this._clearAutoClose();}},
  observers:{'visible, candidates'(visible,candidates){
    this._clearAutoClose();
    this._inFlight=false;
    if(!visible){ this.setData({inFlight:false}); return; }
    const supported=this._calendar.isSupported();
    const rows=(Array.isArray(candidates)?candidates:[]).map(row=>({
      ...row,timeText:row.mode==='daily'?'每天 '+(row.clock||''):plannedLabel(row.startAt,Date.now()),
      marked:supported&&this._calendar.isAdded(this.properties.uid,row),
      label:this._calendar.buttonLabel(supported&&this._calendar.isAdded(this.properties.uid,row)),
      busy:false,status:'',error:''
    }));
    this.setData({rows,supported,inFlight:false});
  }},
  methods:{
    noop(){},
    _clearAutoClose(){ if(this._closeTimer){ clearTimeout(this._closeTimer); this._closeTimer=null; } },
    _scheduleAutoClose(){
      this._clearAutoClose();
      if(!this.properties.visible || !allRowsAdded(this.data.rows)) return;
      this._closeTimer=setTimeout(()=>{
        this._closeTimer=null;
        if(!this.properties.visible || !allRowsAdded(this.data.rows) || this.data.rows.some(row=>row.busy)) return;
        this.triggerEvent('close');
      },AUTO_CLOSE_MS);
    },
    onClose(){ this._clearAutoClose(); if(this.data.rows.some(row=>row.busy)) return; this.triggerEvent('close'); },
    async onAdd(e){
      if(this._inFlight||this.data.inFlight) return;
      const id=e.currentTarget.dataset.id;
      const index=this.data.rows.findIndex(row=>row.taskId===id);
      if(index<0||this.data.rows[index].busy) return;
      this._clearAutoClose();
      this._inFlight=true;
      const rows=this.data.rows.map((row,i)=>i===index?{...row,busy:true,status:'',error:''}:row);
      this.setData({rows,inFlight:true});
      const result=await this._calendar.invoke(rows[index],this.properties.uid);
      const nextRows=this.data.rows.map((row,i)=>{
        if(i!==index) return row;
        if(result.status==='success') return {...row,busy:false,marked:true,label:this._calendar.buttonLabel(true),status:result.message,error:''};
        if(result.status==='denied'||result.status==='failed'||result.status==='expired') return {...row,busy:false,error:result.message||'没有添加到手机日历，请重试'};
        return {...row,busy:false};
      });
      this._inFlight=false;
      this.setData({rows:nextRows,inFlight:false});
      if(result.status==='success' && allRowsAdded(nextRows)) this._scheduleAutoClose();
    }
  }
});
