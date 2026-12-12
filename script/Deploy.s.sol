// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {AgentEscrow} from "../src/AgentEscrow.sol";

contract DeployAgentEscrow is Script {
    function run() external {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address usdc = vm.envAddress("USDC_ADDRESS");
        address referee = vm.envAddress("REFEREE_ADDRESS");
        address feeRecipient = vm.envAddress("FEE_RECIPIENT_ADDRESS");

        vm.startBroadcast(deployerPrivateKey);
        AgentEscrow escrow = new AgentEscrow(usdc, referee, feeRecipient);
        vm.stopBroadcast();

        console.log("AgentEscrow deployed at:", address(escrow));
    }
}