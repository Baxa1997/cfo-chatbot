"""What the browser may send. Anything else is refused with "invalid_input"."""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StrictBool, StringConstraints, model_validator

from ..evals import QUESTION_LIMIT


def _text(longest: int, shortest: int = 0) -> Any:
    return StringConstraints(strip_whitespace=True, min_length=shortest, max_length=longest)


Lang = Literal["uz", "ru", "en"]
Uuid = Annotated[
    str, StringConstraints(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
]
Name = Annotated[str, _text(80, 1)]
ChatText = Annotated[str, _text(4000, 1)]
LongText = Annotated[str, _text(20_000)]
Password = Annotated[str, StringConstraints(min_length=10, max_length=200)]
GivenPassword = Annotated[str, StringConstraints(max_length=500)]
Key = Annotated[str, StringConstraints(max_length=100)]


class Input(BaseModel):
    def given(self) -> dict[str, Any]:
        """Only what was sent, with yes and no as the 1 and 0 that SQLite keeps."""
        return {
            name: int(value) if isinstance(value, bool) else value
            for name, value in self.model_dump(exclude_unset=True).items()
        }


class Change(Input):
    """Everything may be left out. None only marks what was: it can't be sent."""

    @model_validator(mode="before")
    @classmethod
    def _no_empty_values(cls, sent: Any) -> Any:
        if isinstance(sent, dict) and None in sent.values():
            raise ValueError("A value is missing")
        return sent


# ----------------------------------------------------------------- Widget


class WidgetMessage(Input):
    key: Key
    conversationId: Uuid = ""
    text: ChatText
    lang: Lang
    page: Annotated[str, StringConstraints(max_length=2000)] = ""
    context: dict[str, Any] = Field(default_factory=dict)


class WidgetLead(Input):
    key: Key
    conversationId: Uuid = ""
    name: Annotated[str, _text(200)] = ""
    contact: Annotated[str, _text(200)] = ""
    request: Annotated[str, _text(2000)] = ""


class GuideTask(Input):
    id: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,60}$")]
    title: Annotated[str, _text(300)]
    about: Annotated[str, _text(1000)]


class GuideQuestion(Input):
    """What the chat of the CFO.uz web app sends (src/modules/AIGuide/helpers/ai.ts there)."""

    v: Literal[1]
    question: Annotated[str, _text(1000, 1)]
    lang: Lang
    api: Annotated[str, StringConstraints(max_length=200)]
    page: Annotated[str, StringConstraints(max_length=500)] = ""
    conversation: Uuid = ""
    tasks: Annotated[list[GuideTask], Field(max_length=20)] = Field(default_factory=list)


# -------------------------------------------------------------- Dashboard


class Login(Input):
    login: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100, to_lower=True)] = ""
    password: GivenPassword


class NewPassword(Input):
    current: GivenPassword
    password: Password


class NewAssistant(Input):
    name: Name


class AssistantChange(Change):
    name: Name | None = None
    description: LongText | None = None
    instructions: LongText | None = None
    welcome: Annotated[str, _text(500)] | None = None
    color: Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")] | None = None
    default_lang: Lang | None = None
    allowed_origins: Annotated[str, _text(2000)] | None = None
    leads_enabled: StrictBool | None = None
    onboarded: StrictBool | None = None


class TrialMessage(Input):
    role: Literal["user", "assistant"]
    content: Annotated[str, StringConstraints(max_length=20_000)]


class Trial(Input):
    text: ChatText
    lang: Lang
    history: Annotated[list[TrialMessage], Field(max_length=20)]


class ConversationChange(Input):
    mode: Literal["ai", "operator"]


class OperatorReply(Input):
    text: ChatText


class LeadChange(Input):
    status: Literal["new", "reviewed", "incomplete"]


Title = Annotated[str, _text(300)]
Content = Annotated[str, _text(1_000_000)]
Priority = Annotated[int, Field(strict=True, ge=1, le=5)]
Status = Literal["draft", "published"]


class NewKnowledge(Input):
    kind: Literal["text", "qa"]
    title: Title
    content: Content
    priority: Priority
    status: Status


class KnowledgeChange(Change):
    title: Title | None = None
    content: Content | None = None
    priority: Priority | None = None
    status: Status | None = None


class Site(Input):
    url: Annotated[str, _text(2000, 1)]


class TelegramToken(Input):
    token: Annotated[str, _text(200)]


class TelegramAccess(Input):
    access: Literal["approval", "open"]


class TelegramUserChange(Change):
    status: Literal["approved", "blocked"] | None = None
    notify: StrictBool | None = None


class TestQuestion(Input):
    __test__ = False  # Not for pytest.

    question: Annotated[str, _text(1000, 1)]
    expected: Annotated[str, _text(2000)] = ""
    known: StrictBool = True


class NewTestQuestions(Input):
    questions: Annotated[list[TestQuestion], Field(min_length=1, max_length=QUESTION_LIMIT)]


class TestRunStart(Input):
    __test__ = False

    lang: Lang


LoginName = Annotated[
    str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=100, pattern=r"^[A-Za-z0-9._@+-]{3,}$")
]
Role = Literal["operator", "manager"]
Projects = Annotated[list[Annotated[str, StringConstraints(max_length=100)]], Field(max_length=1000)]


class NewStaff(Input):
    name: Name
    login: LoginName
    password: Password
    role: Role
    projects: Projects


class StaffChange(Change):
    name: Name | None = None
    login: LoginName | None = None
    password: Password | None = None
    role: Role | None = None
    projects: Projects | None = None
