'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { ProviderScheduler } = require('../lib/provider-scheduler.js');

describe('ProviderScheduler', () => {
  it('starts with no schedules', () => {
    const ps = new ProviderScheduler();
    assert.equal(ps.getSchedules().length, 0);
  });

  it('adds a schedule', () => {
    const ps = new ProviderScheduler();
    const s = ps.addSchedule('weekday', {
      name: 'Weekday Evenings',
      days: [1, 2, 3, 4, 5],
      startHour: 18,
      endHour: 23
    });
    assert.equal(s.name, 'Weekday Evenings');
    assert.equal(ps.getSchedules().length, 1);
  });

  it('removes a schedule', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('test', { name: 'Test' });
    assert.ok(ps.removeSchedule('test'));
    assert.equal(ps.getSchedules().length, 0);
  });

  it('updates a schedule', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('test', { name: 'Test', maxPeers: 5 });
    ps.updateSchedule('test', { maxPeers: 10 });
    assert.equal(ps.schedules.get('test').maxPeers, 10);
  });

  it('enables and disables schedules', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('test', { name: 'Test', enabled: false });
    assert.equal(ps.schedules.get('test').enabled, false);
    ps.enableSchedule('test');
    assert.equal(ps.schedules.get('test').enabled, true);
    ps.disableSchedule('test');
    assert.equal(ps.schedules.get('test').enabled, false);
  });

  it('detects active schedule based on current time', () => {
    const ps = new ProviderScheduler();
    const now = new Date();
    ps.addSchedule('always', {
      name: 'Always On',
      days: [0, 1, 2, 3, 4, 5, 6],
      startHour: 0,
      endHour: 24
    });
    assert.ok(ps.isActiveNow(now));
  });

  it('detects inactive when no schedule matches', () => {
    const ps = new ProviderScheduler();
    const now = new Date();
    ps.addSchedule('never', {
      name: 'Never',
      days: [],
      startHour: 0,
      endHour: 24
    });
    assert.ok(!ps.isActiveNow(now));
  });

  it('disabled schedule does not match', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('off', {
      name: 'Off',
      days: [0, 1, 2, 3, 4, 5, 6],
      startHour: 0,
      endHour: 24,
      enabled: false
    });
    assert.ok(!ps.isActiveNow());
  });

  it('getActiveSchedule returns matching schedule', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('always', {
      name: 'Always On',
      days: [0, 1, 2, 3, 4, 5, 6],
      startHour: 0,
      endHour: 24
    });
    const active = ps.getActiveSchedule();
    assert.ok(active);
    assert.equal(active.name, 'Always On');
  });

  it('getActiveSchedule returns null when nothing matches', () => {
    const ps = new ProviderScheduler();
    assert.equal(ps.getActiveSchedule(), null);
  });

  it('getCurrentLimits returns limits from active schedule', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('limited', {
      name: 'Limited',
      days: [0, 1, 2, 3, 4, 5, 6],
      startHour: 0,
      endHour: 24,
      maxBandwidthMbps: 100,
      maxPeers: 5
    });
    const limits = ps.getCurrentLimits();
    assert.ok(limits.active);
    assert.equal(limits.maxBandwidthMbps, 100);
    assert.equal(limits.maxPeers, 5);
  });

  it('getCurrentLimits returns inactive when no schedule', () => {
    const ps = new ProviderScheduler();
    const limits = ps.getCurrentLimits();
    assert.ok(!limits.active);
  });

  it('exportConfig and importConfig round-trip', () => {
    const ps = new ProviderScheduler();
    ps.addSchedule('weekday', { name: 'Weekday', days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 });
    ps.addSchedule('weekend', { name: 'Weekend', days: [0, 6], startHour: 10, endHour: 22 });
    const json = ps.exportConfig();

    const ps2 = new ProviderScheduler();
    ps2.importConfig(json);
    assert.equal(ps2.getSchedules().length, 2);
  });

  it('emits schedule-added event', () => {
    const ps = new ProviderScheduler();
    let emitted = null;
    ps.on('schedule-added', e => { emitted = e; });
    ps.addSchedule('test', { name: 'Test' });
    assert.ok(emitted);
    assert.equal(emitted.name, 'Test');
  });

  it('emits schedule-removed event', () => {
    const ps = new ProviderScheduler();
    let emitted = false;
    ps.on('schedule-removed', () => { emitted = true; });
    ps.addSchedule('test', { name: 'Test' });
    ps.removeSchedule('test');
    assert.ok(emitted);
  });

  it('updateSchedule returns null for unknown id', () => {
    const ps = new ProviderScheduler();
    assert.equal(ps.updateSchedule('nonexistent', {}), null);
  });

  it('removeSchedule returns false for unknown id', () => {
    const ps = new ProviderScheduler();
    assert.ok(!ps.removeSchedule('nonexistent'));
  });

  it('handles overnight schedule (endHour < startHour)', () => {
    const ps = new ProviderScheduler();
    const now = new Date();
    now.setHours(23, 30, 0, 0);
    ps.addSchedule('overnight', {
      name: 'Overnight',
      days: [now.getDay()],
      startHour: 22,
      endHour: 6
    });
    assert.ok(ps.isActiveNow(now));
  });

  it('stopMonitoring clears timer', () => {
    const ps = new ProviderScheduler();
    ps._timer = setInterval(() => {}, 999999);
    ps.stopMonitoring();
    assert.equal(ps._timer, null);
  });
});
