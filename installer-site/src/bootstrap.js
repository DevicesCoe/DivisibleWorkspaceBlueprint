import { receiveWebexCallback } from './webex/oauth.js';

if (!receiveWebexCallback()) void import('./main.js');
