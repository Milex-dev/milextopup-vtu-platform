import {setGlobalOptions} from "firebase-functions";

import {FUNCTIONS_REGION} from "./config/runtime";

// Every function must be explicitly regional. There are no minimum instances,
// so the project does not incur idle-instance cost while it is undeployed.
setGlobalOptions({region: FUNCTIONS_REGION, maxInstances: 10});

export {syncDataPlans} from "./admin/sync-data-plans";
export {initializeCustomerAccount} from "./auth/initialize-customer-account";
export {monnifyWebhook} from "./payments/monnify-webhook";
export {provisionVirtualAccount} from "./payments/provision-virtual-account";
export {createSupportTicket} from "./support/create-support-ticket";
export {purchaseAirtime} from "./vtu/purchase-airtime";
export {purchaseData} from "./vtu/purchase-data";
export {reconcileVtuTransaction} from "./vtu/reconcile-transaction";
