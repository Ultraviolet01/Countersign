// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title CountersignVault
/// @notice Holds a company's stablecoin. An agent may pay only bills the owner
/// listed, to that bill's payee, for that bill's amount, inside the owner's
/// limits. Anything outside the limits becomes a proposal the owner countersigns.
contract CountersignVault is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------- types

    enum PayeeStatus {
        Unknown,
        Allowed,
        Blocked
    }

    /// What the vault would do with an agent payment right now.
    enum Decision {
        Pay, // the agent may pay it alone
        NeedsOwner, // the agent may only propose it
        Refuse // nobody should pay it (blocked, already paid, not due, ...)
    }

    struct Bill {
        address payee;
        uint128 amount; // token units
        uint64 firstDue; // unix seconds
        uint32 interval; // seconds between periods; 0 = one-off
        uint32 periods; // number of periods; 0 = until cancelled (recurring only)
        bool active;
        string memo;
    }

    struct Proposal {
        uint256 billId;
        uint32 period;
        bool open;
        string note;
    }

    struct Limits {
        uint128 perPayment; // largest payment the agent may make alone
        uint128 daily; // most the agent may pay alone in any rolling 24 hours
        uint128 cashBuffer; // balance the agent must never go below
    }

    struct Spend {
        uint64 at;
        uint128 amount;
    }

    // ------------------------------------------------------------ constants

    /// The agent may pay a bill this long before it is due.
    uint64 public constant EARLY_WINDOW = 3 days;
    /// At most this many agent payments in any rolling 24 hours.
    uint8 public constant MAX_AGENT_PAYMENTS_PER_DAY = 32;
    uint64 private constant DAY = 1 days;

    // ---------------------------------------------------------------- state

    IERC20 public immutable token;

    address public agent;
    uint64 public agentExpiry;
    bool public paused;

    Limits public limits;

    mapping(address => PayeeStatus) public payeeStatus;
    mapping(address => string) public payeeName;

    Bill[] private _bills;
    mapping(uint256 => mapping(uint32 => bool)) public paid; // billId => period => paid

    Proposal[] private _proposals;
    mapping(uint256 => mapping(uint32 => uint256)) private _openProposal; // billId => period => proposalId + 1

    Spend[MAX_AGENT_PAYMENTS_PER_DAY] private _spends; // ring buffer of the agent's recent payments
    uint8 private _spendHead;

    // --------------------------------------------------------------- events

    event AgentSet(address indexed agent, uint64 expiry);
    event LimitsSet(uint128 perPayment, uint128 daily, uint128 cashBuffer);
    event PayeeSet(address indexed payee, PayeeStatus status, string name);
    event BillAdded(uint256 indexed billId, address indexed payee, uint128 amount, uint64 firstDue, uint32 interval, uint32 periods, string memo);
    event BillCancelled(uint256 indexed billId);
    event BillPaid(uint256 indexed billId, uint32 indexed period, address indexed payee, uint128 amount, bool countersigned, string note);
    event Proposed(uint256 indexed proposalId, uint256 indexed billId, uint32 period, string note);
    event Rejected(uint256 indexed proposalId, string reason);
    event Paused(bool paused);
    event Withdrawn(address indexed to, uint256 amount);

    // --------------------------------------------------------------- errors

    error NotAgent();
    error AgentExpired();
    error IsPaused();
    error NoSuchBill();
    error BillInactive();
    error BadPeriod();
    error NotDueYet();
    error AlreadyPaid();
    error PayeeBlocked();
    error PayeeNotAllowed();
    error OverPerPaymentCap();
    error OverDailyCap();
    error TooManyPayments();
    error BelowCashBuffer();
    error InsufficientBalance();
    error NoSuchProposal();
    error ProposalClosed();
    error AlreadyProposed();
    error ZeroAddress();
    error ZeroAmount();
    error BadSchedule();

    // ------------------------------------------------------------ modifiers

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        if (block.timestamp > agentExpiry) revert AgentExpired();
        if (paused) revert IsPaused();
        _;
    }

    // ---------------------------------------------------------- constructor

    constructor(address owner_, IERC20 token_, address agent_, uint64 agentExpiry_, Limits memory limits_) Ownable(owner_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
        _setLimits(limits_);
        if (agent_ != address(0)) _setAgent(agent_, agentExpiry_);
    }

    // =========================================================== owner side

    function setLimits(Limits calldata limits_) external onlyOwner {
        _setLimits(limits_);
    }

    /// Hire (or re-hire) the agent until `expiry`. Replaces any previous agent.
    function setAgent(address agent_, uint64 expiry) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        _setAgent(agent_, expiry);
    }

    /// Fire the agent at once.
    function revokeAgent() external onlyOwner {
        _setAgent(address(0), 0);
    }

    function setPayee(address payee, PayeeStatus status, string calldata name) external onlyOwner {
        _setPayee(payee, status, name);
    }

    function setPayees(address[] calldata payees, PayeeStatus status, string[] calldata names) external onlyOwner {
        if (payees.length != names.length) revert BadSchedule();
        for (uint256 i; i < payees.length; ++i) _setPayee(payees[i], status, names[i]);
    }

    function addBill(address payee, uint128 amount, uint64 firstDue, uint32 interval, uint32 periods, string calldata memo)
        external
        onlyOwner
        returns (uint256 billId)
    {
        if (payee == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (interval == 0 && periods > 1) revert BadSchedule();
        billId = _bills.length;
        _bills.push(Bill(payee, amount, firstDue, interval, periods, true, memo));
        emit BillAdded(billId, payee, amount, firstDue, interval, periods, memo);
    }

    function cancelBill(uint256 billId) external onlyOwner {
        Bill storage b = _bill(billId);
        b.active = false;
        emit BillCancelled(billId);
    }

    /// Countersign: pay a proposal. The owner's signature overrides the agent's
    /// caps and the cash buffer, but never pays a blocked payee or pays twice.
    function approve(uint256 proposalId) external onlyOwner nonReentrant {
        Proposal storage p = _proposal(proposalId);
        if (!p.open) revert ProposalClosed();
        Bill storage b = _bills[p.billId];
        if (!b.active) revert BillInactive();
        if (paid[p.billId][p.period]) revert AlreadyPaid();
        if (payeeStatus[b.payee] == PayeeStatus.Blocked) revert PayeeBlocked();
        if (token.balanceOf(address(this)) < b.amount) revert InsufficientBalance();

        _closeProposal(proposalId, p);
        _settle(p.billId, p.period, b, true, p.note);
    }

    function reject(uint256 proposalId, string calldata reason) external onlyOwner {
        Proposal storage p = _proposal(proposalId);
        if (!p.open) revert ProposalClosed();
        _closeProposal(proposalId, p);
        emit Rejected(proposalId, reason);
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Paused(false);
    }

    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    // =========================================================== agent side

    /// Pay a listed bill alone. Every rule is checked here, whatever the agent
    /// decided off chain.
    function pay(uint256 billId, uint32 period, string calldata note) external onlyAgent nonReentrant {
        (Decision d, bytes4 why) = _check(billId, period);
        if (d != Decision.Pay) _revertWith(why);
        Bill storage b = _bills[billId];
        _recordSpend(b.amount);
        _settle(billId, period, b, false, note);
    }

    /// Ask the owner to countersign a listed bill the agent may not pay alone.
    function propose(uint256 billId, uint32 period, string calldata note) external onlyAgent returns (uint256 proposalId) {
        Bill storage b = _bill(billId);
        _requireListedAndUnpaid(billId, period, b);
        if (payeeStatus[b.payee] == PayeeStatus.Blocked) revert PayeeBlocked();
        if (_openProposal[billId][period] != 0) revert AlreadyProposed();

        proposalId = _proposals.length;
        _proposals.push(Proposal(billId, period, true, note));
        _openProposal[billId][period] = proposalId + 1;
        emit Proposed(proposalId, billId, period, note);
    }

    // ================================================================ views

    /// What the vault would do if the agent paid this bill period now, and why.
    /// `why` is the selector of the error `pay` would revert with (0 for Pay).
    function checkPayment(uint256 billId, uint32 period) external view returns (Decision decision, bytes4 why) {
        return _check(billId, period);
    }

    function bill(uint256 billId) external view returns (Bill memory) {
        return _bill(billId);
    }

    function billCount() external view returns (uint256) {
        return _bills.length;
    }

    function dueAt(uint256 billId, uint32 period) public view returns (uint64) {
        Bill storage b = _bill(billId);
        return b.firstDue + uint64(b.interval) * period;
    }

    function proposal(uint256 proposalId) external view returns (Proposal memory) {
        return _proposal(proposalId);
    }

    function proposalCount() external view returns (uint256) {
        return _proposals.length;
    }

    /// The open proposal for a bill period, if any.
    function openProposalFor(uint256 billId, uint32 period) external view returns (bool exists, uint256 proposalId) {
        uint256 id = _openProposal[billId][period];
        return (id != 0, id == 0 ? 0 : id - 1);
    }

    /// What the agent paid alone in the last 24 hours, and how many payments.
    function spentLast24h() public view returns (uint256 total, uint256 count) {
        uint64 since = block.timestamp > DAY ? uint64(block.timestamp) - DAY : 0;
        for (uint256 i; i < MAX_AGENT_PAYMENTS_PER_DAY; ++i) {
            Spend memory s = _spends[i];
            if (s.at != 0 && s.at > since) {
                total += s.amount;
                ++count;
            }
        }
    }

    function balance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    // ============================================================ internals

    function _check(uint256 billId, uint32 period) internal view returns (Decision, bytes4) {
        if (billId >= _bills.length) return (Decision.Refuse, NoSuchBill.selector);
        Bill storage b = _bills[billId];
        if (!b.active) return (Decision.Refuse, BillInactive.selector);
        if (!_validPeriod(b, period)) return (Decision.Refuse, BadPeriod.selector);
        if (paid[billId][period]) return (Decision.Refuse, AlreadyPaid.selector);
        if (block.timestamp + EARLY_WINDOW < b.firstDue + uint64(b.interval) * period) {
            return (Decision.Refuse, NotDueYet.selector);
        }

        PayeeStatus st = payeeStatus[b.payee];
        if (st == PayeeStatus.Blocked) return (Decision.Refuse, PayeeBlocked.selector);
        if (st != PayeeStatus.Allowed) return (Decision.NeedsOwner, PayeeNotAllowed.selector);
        if (b.amount > limits.perPayment) return (Decision.NeedsOwner, OverPerPaymentCap.selector);

        (uint256 spent, uint256 count) = spentLast24h();
        if (count >= MAX_AGENT_PAYMENTS_PER_DAY) return (Decision.NeedsOwner, TooManyPayments.selector);
        if (spent + b.amount > limits.daily) return (Decision.NeedsOwner, OverDailyCap.selector);

        uint256 bal = token.balanceOf(address(this));
        if (bal < b.amount) return (Decision.NeedsOwner, InsufficientBalance.selector);
        if (bal - b.amount < limits.cashBuffer) return (Decision.NeedsOwner, BelowCashBuffer.selector);

        return (Decision.Pay, bytes4(0));
    }

    function _requireListedAndUnpaid(uint256 billId, uint32 period, Bill storage b) internal view {
        if (!b.active) revert BillInactive();
        if (!_validPeriod(b, period)) revert BadPeriod();
        if (paid[billId][period]) revert AlreadyPaid();
        if (block.timestamp + EARLY_WINDOW < b.firstDue + uint64(b.interval) * period) revert NotDueYet();
    }

    function _validPeriod(Bill storage b, uint32 period) internal view returns (bool) {
        if (b.interval == 0) return period == 0;
        return b.periods == 0 || period < b.periods;
    }

    function _settle(uint256 billId, uint32 period, Bill storage b, bool countersigned, string memory note) internal {
        paid[billId][period] = true;
        // A payment closes any open proposal for the same bill period.
        uint256 open = _openProposal[billId][period];
        if (open != 0) _closeProposal(open - 1, _proposals[open - 1]);
        token.safeTransfer(b.payee, b.amount);
        emit BillPaid(billId, period, b.payee, b.amount, countersigned, note);
    }

    function _closeProposal(uint256 proposalId, Proposal storage p) internal {
        p.open = false;
        if (_openProposal[p.billId][p.period] == proposalId + 1) delete _openProposal[p.billId][p.period];
    }

    function _recordSpend(uint128 amount) internal {
        _spends[_spendHead] = Spend(uint64(block.timestamp), amount);
        _spendHead = uint8((_spendHead + 1) % MAX_AGENT_PAYMENTS_PER_DAY);
    }

    function _setLimits(Limits memory l) internal {
        limits = l;
        emit LimitsSet(l.perPayment, l.daily, l.cashBuffer);
    }

    function _setAgent(address agent_, uint64 expiry) internal {
        agent = agent_;
        agentExpiry = expiry;
        emit AgentSet(agent_, expiry);
    }

    function _setPayee(address payee, PayeeStatus status, string calldata name) internal {
        if (payee == address(0)) revert ZeroAddress();
        payeeStatus[payee] = status;
        payeeName[payee] = name;
        emit PayeeSet(payee, status, name);
    }

    function _bill(uint256 billId) internal view returns (Bill storage) {
        if (billId >= _bills.length) revert NoSuchBill();
        return _bills[billId];
    }

    function _proposal(uint256 proposalId) internal view returns (Proposal storage) {
        if (proposalId >= _proposals.length) revert NoSuchProposal();
        return _proposals[proposalId];
    }

    function _revertWith(bytes4 selector) internal pure {
        assembly {
            mstore(0, selector)
            revert(0, 4)
        }
    }
}
