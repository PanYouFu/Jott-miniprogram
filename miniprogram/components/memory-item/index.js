const {resolveSwipe}=require('../../utils/swipe-navigation');

Component({
  options: {styleIsolation:'apply-shared'},
  properties: {
    item: {type:Object,value:null},
    bubble: Boolean,
    diameter: Number,
    inScene: Boolean,
    inlineMeta: Boolean,
    highlighted: Boolean,
    busy: Boolean
  },
  data: {offset:0, dragging:false, leaving:false},
  lifetimes: {
    attached() { this.measure(); },
    detached() { clearTimeout(this._leaveTimer); }
  },
  methods: {
    width() {
      if (this.properties.bubble) return this.properties.diameter || 140;
      return this._width || 320;
    },
    reset() {
      this._gesture = null;
      this.setData({offset:0,dragging:false,leaving:false});
    },
    onStart(e) {
      clearTimeout(this._leaveTimer);
      this._didSwipe = false;
      if (this.properties.busy || !e.touches || !e.touches[0]) return;
      const touch=e.touches[0];
      this._gesture={x:touch.clientX,y:touch.clientY,axis:'',dx:0,rawDx:0,rawDy:0};
      this.setData({offset:0,dragging:true,leaving:false});
      this.triggerEvent('gesturestart',{});
    },
    onMove(e) {
      const gesture=this._gesture;
      if (!gesture || this.properties.busy || !e.touches || !e.touches[0]) return;
      const dx=e.touches[0].clientX-gesture.x;
      const dy=e.touches[0].clientY-gesture.y;
      if (!gesture.axis) {
        if (Math.max(Math.abs(dx),Math.abs(dy))<7) return;
        gesture.axis=Math.abs(dy)>=Math.abs(dx)?'y':'x';
      }
      if (gesture.axis!=='x') return;
      gesture.rawDx=dx;
      gesture.rawDy=dy;
      gesture.dx=Math.max(0,dx);
      this.setData({offset:dx>0?Math.min(gesture.dx,Math.max(this.width(),88)):0});
    },
    onEnd() {
      const gesture=this._gesture;
      this._gesture=null;
      if (gesture && gesture.axis) this._didSwipe=true;
      if (gesture) this.triggerEvent('gestureend',{});
      if (gesture && resolveSwipe({dx:gesture.rawDx,dy:gesture.rawDy,onCard:true})==='next') {
        this.triggerEvent('next',{});
        this.reset();
        return;
      }
      if (!gesture || gesture.axis!=='x' || gesture.dx<=0 || this.properties.busy) {
        this.reset();
        return;
      }
      const width=this.width();
      const threshold=Math.min(88,Math.max(44,width*0.3));
      if (gesture.dx < threshold) {
        this.reset();
        return;
      }
      this.setData({offset:Math.min(width,threshold+36),dragging:false,leaving:true});
      this.triggerEvent('complete',{taskId:this.data.item._id});
      this._leaveTimer=setTimeout(()=>{
        this.setData({offset:0,leaving:false});
      },this.properties.bubble?200:220);
    },
    onCancel() { this.triggerEvent('gestureend',{}); this.reset(); },
    open() {
      if (this._didSwipe) return;
      this._didSwipe=false;
      if (!this.properties.busy) this.triggerEvent('detail',{taskId:this.data.item._id});
    },
    measure() {
      if (!this.createSelectorQuery) return;
      this.createSelectorQuery().select('.memory').boundingClientRect(rect=>{
        if (rect && rect.width) this._width=rect.width;
      }).exec();
    }
  }
});
