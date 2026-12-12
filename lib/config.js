// HTTPS 与 WSS 通过同一个反向代理。
const origin = 'https://ecg-iot.zcec.top'
module.exports = {
  api: origin + '/api',
  socket: origin.replace(/^http/, 'ws') + '/ws'
}
