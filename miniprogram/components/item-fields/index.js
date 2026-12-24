'use strict';
const {textLength, LIMIT} = require('../../utils/capture-draft');
const UTC8 = 8 * 3600000;
const dateOf = value => new Date((value ? Date.parse(value) : Date.now()) + UTC8).toISOString().slice(0, 10);
const timeOf = value => value ? new Date(Date.parse(value) + UTC8).toISOString().slice(11, 16) : '09:00';
const combine = (date, time) => new Date(date + 'T' + time + ':00+08:00').toISOString();
const dateLabelOf = value => value ? Number(value.slice(5, 7)) + '月' + Number(value.slice(8, 10)) + '日' : '';

Component({
  options: {styleIsolation: 'apply-shared'},
  properties: {
    value: {type: Object, value: {}},
    scenes: {type: Array, value: []},
    sceneOptions: {type: Array, value: []}
  },
  data: {dateValue:'', dateLabel:'', timeValue:'', hasTime:false, sceneIndex:0, proposalName:'', isProposal:false, count:0, tooLong:false, contentEmpty:true},
  observers: {
    'value, sceneOptions'(value, options) {
      if (!value) return;
      const scene = value.scene || value.scene_id || null;
      const key = !scene ? ''
        : typeof scene === 'string' ? 'id:' + scene
        : scene.proposalId ? 'proposal:' + scene.proposalId : 'id:' + scene.id;
      const list = options && options.length ? options : [{key:'',label:'未归类',scene:null}];
      const index = Math.max(0, list.findIndex(option => option.key === key));
      const count = textLength(value.content);
      const dateValue = dateOf(value.planned_at);
      this.setData({
        dateValue, dateLabel: dateLabelOf(dateValue), timeValue: timeOf(value.planned_at),
        hasTime: Boolean(value.planned_at), sceneIndex: index, proposalName: scene && scene.proposalName || scene && scene.name || '',
        isProposal: Boolean(scene && scene.proposalId), count,
        tooLong: count > LIMIT, contentEmpty: count === 0
      });
    }
  },
  methods: {
    change(patch) { this.triggerEvent('change', patch); },
    onContent(e) { this.change({content:e.detail.value}); },
    onScene(e) {
      const option = this.properties.sceneOptions[Number(e.detail.value)] || {scene:null};
      this.change({scene: option.scene || null});
    },
    onProposal(e) { this.change({proposalName:e.detail.value}); },
    onToggleTime() {
      this.change({planned_at:this.data.hasTime ? null : combine(dateOf(null), '09:00')});
    },
    onDate(e) { this.change({planned_at:combine(e.detail.value, this.data.timeValue)}); },
    onTime(e) { this.change({planned_at:combine(this.data.dateValue, e.detail.value)}); },
    onRoutine(e) { this.change({routine:Boolean(e.detail.value)}); },
    onRoutineTap() { this.onRoutine({detail:{value:!Boolean(this.properties.value && this.properties.value.routine)}}); }
  }
});
