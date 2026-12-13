// Original teaching fragments. The numbers below are inputs, never board data.
(function () {
  'use strict';
  const kiosk = `# Bench model · kiosk panel
[+script] panel-start = {
    display_msg "Panel bring-up"
    # @bootlane provides=/dev/ser10 ready=60
    devc-serpl011-rpi5 -u10 &
    procmgr_symlink /dev/ser10 /dev/console
    reopen /dev/console 0.7

    waitfor /dev/sd0 5.0
    # @bootlane provides=/dev/sd0 ready=240
    devb-sdmmc-bcm2712 disk name=sd &
    # @bootlane cost=180 independent
    panel-cache --prime
    # @bootlane needs=/dev/sd0 cost=30
    panel-scene --load /dev/sd0

    # @bootlane provides=/dev/input ready=120
    panel-input &
    waitfor /dev/input 0.6
    display_msg "Panel ready"
}`;
  const overlap = `# Bench model · cold storage
[+script] storage-start = {
    # @bootlane provides=/dev/sd0 ready=450
    devb-sdmmc-bcm2712 disk name=sd &
    waitfor /dev/sd0 1.0
    # @bootlane independent cost=360
    render-badge --from-rom
    # @bootlane needs=/dev/sd0 cost=40
    open-catalog /dev/sd0
}`;
  const network = `# Bench model · DHCP startup
[+script] net-start = {
    io-sock -m phy -d genet
    waitfor /dev/en0
    dhcpcd -bqq en0
    display_msg "Network request sent"
}`;
  const timeout = `# Bench model · slow encoder
[+script] encoder-start = {
    # @bootlane provides=/dev/encoder ready=365
    encoder-manager &
    [+external] waitfor /dev/encoder 0.3 25
    # @bootlane needs=/dev/encoder cost=50
    encoder-client --inspect
}`;
  const before = `TIMESTAMP: (IFS SCRIPT START) at 0.472031 seconds
TIMESTAMP: (Console) at 0.576840 seconds
TIMESTAMP: (Storage check) at 5.581282 seconds
TIMESTAMP: (First frame) at 5.846112 seconds
TIMESTAMP: (Input ready) at 6.036500 seconds`;
  const after = `TIMESTAMP: (IFS SCRIPT START) at 0.521141 seconds
TIMESTAMP: (Console) at 0.623611 seconds
TIMESTAMP: (Storage check) at 0.910021 seconds
TIMESTAMP: (First frame) at 0.968832 seconds
TIMESTAMP: (Input ready) at 1.173812 seconds`;

  const samples = { kiosk, overlap, network, timeout, before, after };
  if (typeof module === 'object' && module.exports) module.exports = samples;
  else globalThis.BootBench = samples;
})();
