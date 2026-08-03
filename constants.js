'use strict';

// MT Standard Continuous Output, checksum disabled.
// STX SWA SWB SWC WWWWWW TTTTTT CR  = 17 bytes
module.exports = {
  STX: 0x02,
  CR: 0x0d,
  FRAME_LEN: 17,

  OFF_SWA: 1,
  OFF_SWB: 2,
  OFF_SWC: 3,
  OFF_WEIGHT: 4,
  OFF_TARE: 10,
  OFF_CR: 16,

  // Status bytes always carry bit5=1 and bit6=0, so they land in 0x20..0x3F.
  isStatusByte: (b) => (b & 0x60) === 0x20,
};
