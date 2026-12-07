const { EventEmitter } = require('node:events');

class ProviderScheduler extends EventEmitter {
  constructor(config = {}) {
    super();
    this.schedules = new Map();
    this.active = false;
    this.checkInterval = config.checkInterval || 60000;
    this._timer = null;
    this.timezone = config.timezone || 'UTC';
  }

  addSchedule(id, schedule) {
    const entry = {
      id,
      name: schedule.name || id,
      days: schedule.days || [0, 1, 2, 3, 4, 5, 6],
      startHour: schedule.startHour != null ? schedule.startHour : 0,
      startMinute: schedule.startMinute || 0,
      endHour: schedule.endHour != null ? schedule.endHour : 24,
      endMinute: schedule.endMinute || 0,
      enabled: schedule.enabled !== false,
      maxBandwidthMbps: schedule.maxBandwidthMbps || null,
      maxPeers: schedule.maxPeers || null,
      contentFilter: schedule.contentFilter || null,
      createdAt: Date.now()
    };

    this.schedules.set(id, entry);
    this.emit('schedule-added', entry);
    return entry;
  }

  removeSchedule(id) {
    const removed = this.schedules.delete(id);
    if (removed) this.emit('schedule-removed', { id });
    return removed;
  }

  updateSchedule(id, updates) {
    const schedule = this.schedules.get(id);
    if (!schedule) return null;
    Object.assign(schedule, updates);
    this.emit('schedule-updated', schedule);
    return schedule;
  }

  enableSchedule(id) {
    return this.updateSchedule(id, { enabled: true });
  }

  disableSchedule(id) {
    return this.updateSchedule(id, { enabled: false });
  }

  isActiveNow(date) {
    if (!date) date = new Date();
    const day = date.getDay();
    const hour = date.getHours();
    const minute = date.getMinutes();
    const timeMinutes = hour * 60 + minute;

    for (const [, schedule] of this.schedules) {
      if (!schedule.enabled) continue;
      if (!schedule.days.includes(day)) continue;

      const startMinutes = schedule.startHour * 60 + schedule.startMinute;
      const endMinutes = schedule.endHour * 60 + schedule.endMinute;

      if (endMinutes <= startMinutes) {
        if (timeMinutes >= startMinutes || timeMinutes < endMinutes) return true;
      } else {
        if (timeMinutes >= startMinutes && timeMinutes < endMinutes) return true;
      }
    }

    return false;
  }

  getActiveSchedule(date) {
    if (!date) date = new Date();
    const day = date.getDay();
    const hour = date.getHours();
    const minute = date.getMinutes();
    const timeMinutes = hour * 60 + minute;

    for (const [, schedule] of this.schedules) {
      if (!schedule.enabled) continue;
      if (!schedule.days.includes(day)) continue;

      const startMinutes = schedule.startHour * 60 + schedule.startMinute;
      const endMinutes = schedule.endHour * 60 + schedule.endMinute;

      let matches = false;
      if (endMinutes <= startMinutes) {
        matches = timeMinutes >= startMinutes || timeMinutes < endMinutes;
      } else {
        matches = timeMinutes >= startMinutes && timeMinutes < endMinutes;
      }

      if (matches) return schedule;
    }

    return null;
  }

  getCurrentLimits(date) {
    const schedule = this.getActiveSchedule(date);
    if (!schedule) {
      return { active: false, maxBandwidthMbps: null, maxPeers: null, contentFilter: null };
    }
    return {
      active: true,
      scheduleName: schedule.name,
      maxBandwidthMbps: schedule.maxBandwidthMbps,
      maxPeers: schedule.maxPeers,
      contentFilter: schedule.contentFilter
    };
  }

  startMonitoring() {
    if (this._timer) return;
    let wasActive = this.isActiveNow();
    this.active = wasActive;

    this._timer = setInterval(() => {
      const nowActive = this.isActiveNow();
      if (nowActive !== wasActive) {
        wasActive = nowActive;
        this.active = nowActive;
        if (nowActive) {
          this.emit('schedule-start', this.getActiveSchedule());
        } else {
          this.emit('schedule-end');
        }
      }
    }, this.checkInterval);
  }

  stopMonitoring() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  getSchedules() {
    return [...this.schedules.values()];
  }

  getNextTransition(date) {
    if (!date) date = new Date();
    const day = date.getDay();
    const hour = date.getHours();
    const minute = date.getMinutes();
    const timeMinutes = hour * 60 + minute;
    const isCurrentlyActive = this.isActiveNow(date);

    let nearest = Infinity;
    let transitionType = null;

    for (const [, schedule] of this.schedules) {
      if (!schedule.enabled) continue;

      const startMinutes = schedule.startHour * 60 + schedule.startMinute;
      const endMinutes = schedule.endHour * 60 + schedule.endMinute;

      for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
        const checkDay = (day + dayOffset) % 7;
        if (!schedule.days.includes(checkDay)) continue;

        const baseOffset = dayOffset * 24 * 60;

        if (!isCurrentlyActive) {
          const startDiff = baseOffset + startMinutes - timeMinutes;
          if (startDiff > 0 && startDiff < nearest) {
            nearest = startDiff;
            transitionType = 'start';
          }
        } else {
          const endDiff = baseOffset + endMinutes - timeMinutes;
          if (endDiff > 0 && endDiff < nearest) {
            nearest = endDiff;
            transitionType = 'end';
          }
        }
      }
    }

    if (nearest === Infinity) return null;
    return { minutesUntil: nearest, type: transitionType };
  }

  exportConfig() {
    return JSON.stringify([...this.schedules.values()], null, 2);
  }

  importConfig(json) {
    const schedules = typeof json === 'string' ? JSON.parse(json) : json;
    this.schedules.clear();
    for (const s of schedules) {
      this.schedules.set(s.id, s);
    }
    this.emit('config-imported', { count: this.schedules.size });
  }
}

module.exports = { ProviderScheduler };
