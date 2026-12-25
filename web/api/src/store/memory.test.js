import test from "node:test";
import {createMemoryStore} from "./index.js";
import {storeContract} from "./contract.js";

storeContract(test, "memory store", async ({clock}) => createMemoryStore({clock}));
