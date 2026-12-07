// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CountersignVault} from "./CountersignVault.sol";

/// @title CountersignFactory
/// @notice Creates a company's vault in one signature. The caller owns it.
contract CountersignFactory {
    IERC20 public immutable token;

    mapping(address => address[]) private _vaultsOf;
    address[] public allVaults;

    event VaultCreated(address indexed owner, address indexed vault, string name);

    constructor(IERC20 token_) {
        token = token_;
    }

    function createVault(string calldata name, address agent, uint64 agentExpiry, CountersignVault.Limits calldata limits)
        external
        returns (address vault)
    {
        vault = address(new CountersignVault(msg.sender, token, agent, agentExpiry, limits));
        _vaultsOf[msg.sender].push(vault);
        allVaults.push(vault);
        emit VaultCreated(msg.sender, vault, name);
    }

    /// Vaults created by `owner`. A vault handed to someone else still lists
    /// under its creator; read `owner()` on the vault for the current owner.
    function vaultsOf(address owner) external view returns (address[] memory) {
        return _vaultsOf[owner];
    }

    function vaultCount() external view returns (uint256) {
        return allVaults.length;
    }
}
