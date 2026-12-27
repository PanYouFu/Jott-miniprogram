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
  data: {dateValue:'', dateLabel:'', timeValue:'09:00', hasTime:false, hasDateOnly:false, timeText:'', sceneIndex:0, proposalName:'', isProposal:false, count:0, tooLong:false, contentEmpty:true},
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
      const exact = Boolean(value.planned_at);
      const dateOnly = !exact && Boolean(value.planned_date);
      const dateValue = exact ? dateOf(value.planned_at) : (dateOnly ? value.planned_date : dateOf(null));
      this.setData({
        dateValue, dateLabel: dateLabelOf(value.planned_date || (exact ? dateOf(value.planned_at) : '')), timeValue: timeOf(value.planned_at),
        hasTime: exact, hasDateOnly: dateOnly, timeText: String(value.time_text || ''), sceneIndex: index, proposalName: scene && scene.proposalName || scene && scene.name || '',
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
    onEnableExact() { this.change({planned_at:combine(this.data.dateValue, this.data.timeValue || '09:00'),planned_date:null,time_text:null}); },
    onDate(e) { this.change({planned_at:combine(e.detail.value, this.data.timeValue || '09:00'),planned_date:null,time_text:null}); },
    onDateOnly(e) { this.change({planned_at:null,planned_date:e.detail.value,time_text:null}); },
    onTime(e) { this.change({planned_at:combine(this.data.dateValue, e.detail.value),planned_date:null,time_text:null}); },
    onClearTime() { this.change({planned_at:null,planned_date:null,time_text:null}); },
    onRoutine(e) { this.change({routine:Boolean(e.detail.value)}); },
    onRoutineTap() { this.onRoutine({detail:{value:!Boolean(this.properties.value && this.properties.value.routine)}}); }
  }
});
