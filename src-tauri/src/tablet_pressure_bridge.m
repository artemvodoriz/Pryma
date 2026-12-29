#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum {
  PRYMA_EV_FIELD_TYPE = 1 << 0,
  PRYMA_EV_FIELD_PRECISE_SCROLL = 1 << 1,
  PRYMA_EV_FIELD_PHASE = 1 << 2,
  PRYMA_EV_FIELD_MOMENTUM_PHASE = 1 << 3,
  PRYMA_EV_FIELD_SUBTYPE = 1 << 4,
  PRYMA_EV_FIELD_POINTING_DEVICE = 1 << 5,
  PRYMA_EV_FIELD_ENTERING_PROX = 1 << 6,
  PRYMA_EV_FIELD_PRESSURE = 1 << 7,
};

typedef struct {
  int32_t ok;
  uint64_t ev_type;
  int16_t subtype;
  int32_t has_subtype;
  float pressure;
  int32_t has_pressure;
  uint64_t pointing_device;
  int32_t has_pointing_device;
  int32_t is_entering_prox;
  int32_t has_entering_prox;
  int32_t has_precise_scroll;
  int32_t has_scroll_info;
  uint64_t phase;
  uint64_t momentum_phase;
  uint8_t failed_mask;
  char err_field[32];
  char exc_name[128];
  char exc_reason[384];
  char event_desc[384];
} PrymaEventSnapshot;

static void pryma_copy_nsstring(NSString *src, char *dst, size_t dst_len) {
  if (!dst || dst_len == 0) {
    return;
  }
  dst[0] = '\0';
  if (!src) {
    return;
  }
  @try {
    const char *utf8 = [src UTF8String];
    if (utf8) {
      strncpy(dst, utf8, dst_len - 1);
      dst[dst_len - 1] = '\0';
    }
  } @catch (NSException *ignored) {
    (void)ignored;
  }
}

static void pryma_record_exception(PrymaEventSnapshot *out,
                                   NSEvent *event,
                                   uint8_t field_bit,
                                   const char *field_name,
                                   NSException *ex) {
  out->ok = 0;
  out->failed_mask |= field_bit;
  if (out->err_field[0] == '\0' && field_name) {
    strncpy(out->err_field, field_name, sizeof(out->err_field) - 1);
    out->err_field[sizeof(out->err_field) - 1] = '\0';
  }
  if (out->exc_name[0] == '\0') {
    pryma_copy_nsstring([ex name], out->exc_name, sizeof(out->exc_name));
  }
  if (out->exc_reason[0] == '\0') {
    pryma_copy_nsstring([ex reason], out->exc_reason, sizeof(out->exc_reason));
  }
  if (out->event_desc[0] == '\0' && event) {
    @try {
      pryma_copy_nsstring([event description], out->event_desc,
                          sizeof(out->event_desc));
    } @catch (NSException *ignored) {
      (void)ignored;
    }
  }
}

static uint8_t pryma_disabled_for_type(const uint8_t *disabled_by_type,
                                       uint64_t ev_type) {
  if (!disabled_by_type || ev_type >= 64) {
    return 0;
  }
  return disabled_by_type[ev_type];
}

void pryma_read_nsevent(const void *event_ptr,
                        const uint8_t *disabled_by_type,
                        PrymaEventSnapshot *out) {
  if (!out) {
    return;
  }
  memset(out, 0, sizeof(*out));
  out->ok = 1;

  if (!event_ptr) {
    out->ok = 0;
    out->failed_mask = PRYMA_EV_FIELD_TYPE;
    strncpy(out->err_field, "null_event", sizeof(out->err_field) - 1);
    return;
  }

  NSEvent *event = (__bridge NSEvent *)event_ptr;

  @try {
    out->ev_type = (uint64_t)[event type];
  } @catch (NSException *ex) {
    pryma_record_exception(out, event, PRYMA_EV_FIELD_TYPE, "type", ex);
    return;
  }

  const uint8_t disabled = pryma_disabled_for_type(disabled_by_type, out->ev_type);

  if (out->ev_type == (uint64_t)NSEventTypeScrollWheel) {
    BOOL precise = NO;
    uint64_t phase = 0;
    uint64_t momentum = 0;

    if ((disabled & PRYMA_EV_FIELD_PRECISE_SCROLL) == 0) {
      @try {
        precise = [event hasPreciseScrollingDeltas];
        out->has_scroll_info = 1;
      } @catch (NSException *ex) {
        pryma_record_exception(out, event, PRYMA_EV_FIELD_PRECISE_SCROLL,
                               "hasPreciseScrollingDeltas", ex);
      }
    }
    if ((disabled & PRYMA_EV_FIELD_PHASE) == 0) {
      @try {
        phase = (uint64_t)[event phase];
      } @catch (NSException *ex) {
        pryma_record_exception(out, event, PRYMA_EV_FIELD_PHASE, "phase", ex);
      }
    }
    if ((disabled & PRYMA_EV_FIELD_MOMENTUM_PHASE) == 0) {
      @try {
        momentum = (uint64_t)[event momentumPhase];
      } @catch (NSException *ex) {
        pryma_record_exception(out, event, PRYMA_EV_FIELD_MOMENTUM_PHASE,
                               "momentumPhase", ex);
      }
    }

    out->has_precise_scroll = precise ? 1 : 0;
    out->phase = phase;
    out->momentum_phase = momentum;
    return;
  }

  if (out->ev_type == (uint64_t)NSEventTypeTabletProximity) {
    if ((disabled & PRYMA_EV_FIELD_POINTING_DEVICE) == 0) {
      @try {
        out->pointing_device = (uint64_t)[event pointingDeviceType];
        out->has_pointing_device = 1;
      } @catch (NSException *ex) {
        pryma_record_exception(out, event, PRYMA_EV_FIELD_POINTING_DEVICE,
                               "pointingDeviceType", ex);
      }
    }
    if ((disabled & PRYMA_EV_FIELD_ENTERING_PROX) == 0) {
      @try {
        out->is_entering_prox = [event isEnteringProximity] ? 1 : 0;
        out->has_entering_prox = 1;
      } @catch (NSException *ex) {
        pryma_record_exception(out, event, PRYMA_EV_FIELD_ENTERING_PROX,
                               "isEnteringProximity", ex);
      }
    }
    return;
  }

  if (out->ev_type == (uint64_t)NSEventTypeTabletPoint) {
    if ((disabled & PRYMA_EV_FIELD_PRESSURE) == 0) {
      @try {
        out->pressure = [event pressure];
        out->has_pressure = 1;
      } @catch (NSException *ex) {
        pryma_record_exception(out, event, PRYMA_EV_FIELD_PRESSURE, "pressure",
                               ex);
      }
    }
    return;
  }

  // Only query `subtype` for mouse events; AppKit throws
  // NSInternalInconsistencyException when calling `subtype` on TabletProximity
  // (type 24) and it is not needed for TabletPoint/TabletProximity handling.
  if ((out->ev_type == (uint64_t)NSEventTypeLeftMouseDown ||
       out->ev_type == (uint64_t)NSEventTypeLeftMouseDragged ||
       out->ev_type == (uint64_t)NSEventTypeLeftMouseUp ||
       out->ev_type == (uint64_t)NSEventTypeMouseMoved) &&
      (disabled & PRYMA_EV_FIELD_SUBTYPE) == 0) {
    @try {
      out->subtype = (int16_t)[event subtype];
      out->has_subtype = 1;
    } @catch (NSException *ex) {
      pryma_record_exception(out, event, PRYMA_EV_FIELD_SUBTYPE, "subtype", ex);
    }
  }
}

void pryma_read_nsevent_pressure(const void *event_ptr,
                                 uint64_t ev_type,
                                 const uint8_t *disabled_by_type,
                                 PrymaEventSnapshot *out) {
  if (!out) {
    return;
  }
  memset(out, 0, sizeof(*out));
  out->ok = 1;
  out->ev_type = ev_type;

  if (!event_ptr) {
    out->ok = 0;
    out->failed_mask = PRYMA_EV_FIELD_PRESSURE;
    strncpy(out->err_field, "null_event", sizeof(out->err_field) - 1);
    return;
  }

  const uint8_t disabled = pryma_disabled_for_type(disabled_by_type, ev_type);
  if ((disabled & PRYMA_EV_FIELD_PRESSURE) != 0) {
    return;
  }

  NSEvent *event = (__bridge NSEvent *)event_ptr;
  @try {
    out->pressure = [event pressure];
    out->has_pressure = 1;
  } @catch (NSException *ex) {
    pryma_record_exception(out, event, PRYMA_EV_FIELD_PRESSURE, "pressure", ex);
  }
}
