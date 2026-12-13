# Public reference inputs

These two files are unmodified source inputs from the QNX GitHub organization. Their original [Apache 2.0 license](LICENSE.txt) applies. The MIT license of the surrounding tool applies to Bootlane's own work. No target software or SDK binaries are included.

| Local input | Source pinned to commit | SHA-256 |
| --- | --- | --- |
| [Pi 4](rpi4/rpi4.build) | [QNX BCM2711 BSP](https://github.com/qnx/bsp_raspberrypi-bcm2711-rpi4/blob/0e193945ce81c39845ebaec915d6b538bc5a8461/images/rpi4.build) | `933b999fcd8918defcadc4751cf8b18fc97b825774235a56501f260dbbff9c33` |
| [Pi 5](rpi5/rpi5.build) | [QNX BCM2712 BSP](https://github.com/qnx/bsp_raspberrypi-bcm2712-rpi5/blob/573dda1a1ca387551e5413eeb84db5a4721e5ce3/images/rpi5.build) | `5171f670b64e49f9057dfd96a6b2531e14dee236a43dfdfcbf4bd69e56176b35` |

Use these as text fixtures. Building a target image requires the rest of the corresponding BSP, QNX SDP 8.0, the required packages and appropriate licenses. See the upstream [Pi 4](https://github.com/qnx/bsp_raspberrypi-bcm2711-rpi4/tree/0e193945ce81c39845ebaec915d6b538bc5a8461) and [Pi 5](https://github.com/qnx/bsp_raspberrypi-bcm2712-rpi5/tree/573dda1a1ca387551e5413eeb84db5a4721e5ce3) instructions. These samples illustrate launch order. Nothing here executes those commands.
